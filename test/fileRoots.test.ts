// Which folders a remote device may use in the Files tab (Dec 16 2026, VPS file management P1).
import { describe, expect, it } from 'vitest';
import { remoteFileAccess, rootFromRequest } from '../server/fileRoots.js';

const HOME = '/home/kason';
const deps = (known: string[]) => ({ home: HOME, knownRoots: () => known });

describe('remoteFileAccess', () => {
  const known = ['/home/kason/apps/shop', '/srv/site', '/home/kason/.config/tool'];

  it('allows a known project and any folder inside it', () => {
    expect(remoteFileAccess('/home/kason/apps/shop', deps(known))).toEqual({ ok: true });
    expect(remoteFileAccess('/home/kason/apps/shop/src', deps(known))).toEqual({ ok: true });
    expect(remoteFileAccess('/srv/site/', deps(known))).toEqual({ ok: true });
  });

  it('refuses a folder no session or project ever used, and a sibling that only shares a prefix', () => {
    expect(remoteFileAccess('/home/kason/apps/other', deps(known)).ok).toBe(false);
    expect(remoteFileAccess('/home/kason/apps/shop-old', deps(known)).ok).toBe(false);
    expect(remoteFileAccess('/etc', deps(known)).ok).toBe(false);
  });

  it('never the home folder, a folder above it, or a home dot-folder, even when a project sits there', () => {
    expect(remoteFileAccess('/home/kason', deps([...known, '/home/kason'])).ok).toBe(false);
    expect(remoteFileAccess('/home', deps([...known, '/home'])).ok).toBe(false);
    expect(remoteFileAccess('/home/kason/.config/tool', deps(known)).ok).toBe(false);
    expect(remoteFileAccess('/home/kason/.ssh', deps([...known, '/home/kason/.ssh'])).ok).toBe(false);
  });

  it('normalizes the path before deciding (no way up through ..)', () => {
    expect(remoteFileAccess('/home/kason/apps/shop/../../.ssh', deps(known)).ok).toBe(false);
    expect(remoteFileAccess('relative/path', deps(known)).ok).toBe(false);
  });
});

describe('rootFromRequest', () => {
  it('answers nothing when the query and the body name different folders', () => {
    expect(rootFromRequest({ query: { root: '/a/b' }, body: { root: '/c/d' }, path: '/files/trash' })).toBe('');
    expect(rootFromRequest({ query: { root: '/a/b' }, body: { root: '/a/b' }, path: '/files/trash' })).toBe('/a/b');
  });

  it('reads the project root from the query, else the body, else the absolute path of /files/resolve', () => {
    expect(rootFromRequest({ query: { root: '/a/b' }, body: undefined, path: '/files/list' })).toBe('/a/b');
    expect(rootFromRequest({ query: {}, body: { root: '/c/d' }, path: '/files/write' })).toBe('/c/d');
    expect(rootFromRequest({ query: { path: '/e/f/g.txt' }, body: undefined, path: '/files/resolve' })).toBe('/e/f/g.txt');
    expect(rootFromRequest({ query: {}, body: {}, path: '/files/list' })).toBe('');
  });
});

describe('createRemoteFileGuard (mounted on /files)', () => {
  const rig = async (local: boolean) => {
    const express = (await import('express')).default;
    const { createServer } = await import('node:http');
    const { createRemoteFileGuard } = await import('../server/fileRoots.js');
    const app = express();
    app.use(express.json());
    app.use('/api/files', createRemoteFileGuard({ ...deps(['/home/kason/apps/shop']), isLocal: () => local }));
    app.all('/api/files/{*rest}', (_req, res) => { res.json({ ok: true }); });
    const server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    return { url: `http://127.0.0.1:${port}/api`, close: () => new Promise<void>((r) => server.close(() => r())) };
  };

  it('lets this computer through anywhere, and a remote device only into a known project', async () => {
    const local = await rig(true);
    expect((await fetch(`${local.url}/files/list?root=/etc/ssh`)).status).toBe(200);
    await local.close();
    const remote = await rig(false);
    expect((await fetch(`${remote.url}/files/list?root=/home/kason/apps/shop`)).status).toBe(200);
    const refused = await fetch(`${remote.url}/files/list?root=/home/kason`);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'root_not_allowed' });
    expect((await fetch(`${remote.url}/files/write`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: '/home/kason/.ssh', path: 'x' }) })).status).toBe(403);
    expect((await fetch(`${remote.url}/files/resolve?path=/etc/passwd`)).status).toBe(403);
    expect((await fetch(`${remote.url}/files/upload?root=/srv/x&path=a`, { method: 'PUT', body: 'x' })).status).toBe(403);
    await remote.close();
  });
});

describe('the guard is mounted before every Files route', () => {
  it('apiRouter.ts uses it on /files ahead of the first /files route', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../server/apiRouter.ts', import.meta.url), 'utf8');
    const guard = src.indexOf("router.use('/files', createRemoteFileGuard(");
    const firstRoute = src.search(/router\.(get|post|put|delete)\('\/files\//);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(firstRoute);
  });
});
