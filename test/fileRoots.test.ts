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
    // Its path is what it looks up, so a known root beside it changes nothing.
    expect(rootFromRequest({ query: { root: '/a/b', path: '/etc/passwd' }, body: undefined, path: '/files/resolve' })).toBe('/etc/passwd');
  });
});

describe('createRemoteFileGuard (mounted on /files)', () => {
  const rig = async (local: boolean, known = ['/home/kason/apps/shop'], home = HOME) => {
    const express = (await import('express')).default;
    const { createServer } = await import('node:http');
    const { createRemoteFileGuard } = await import('../server/fileRoots.js');
    const app = express();
    app.use(express.json());
    app.use('/api/files', createRemoteFileGuard({ home, knownRoots: () => known, isLocal: () => local }));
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

// Found in review (Dec 31 2026): AASC's data inside a known project could be rewritten from the Files tab, levels and all.
describe('AASC’s own data inside a known project', () => {
  it('is out of reach of every Files route, for a remote device only', async () => {
    const { mkdtemp, mkdir, writeFile, symlink, realpath, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const express = (await import('express')).default;
    const { createServer } = await import('node:http');
    const { createRemoteFileGuard } = await import('../server/fileRoots.js');
    const project = await realpath(await mkdtemp(join(tmpdir(), 'aasc-files-')));
    await mkdir(join(project, 'data'));
    await mkdir(join(project, 'src'));
    await writeFile(join(project, 'data', 'notes.txt'), 'x');
    await symlink(join(project, 'data'), join(project, 'src', 'link'));
    const before = process.env.APP_USER_DATA;
    process.env.APP_USER_DATA = join(project, 'data');
    const app = express();
    app.use(express.json());
    app.use('/api/files', createRemoteFileGuard({ ...deps([project]), isLocal: (req) => req.headers['x-local'] === '1' }));
    app.all('/api/files/{*rest}', (_req, res) => { res.json({ ok: true }); });
    const server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/files`;
    const get = (path: string, headers = {}) => fetch(`${url}${path}${path.includes('?') ? '&' : '?'}root=${encodeURIComponent(project)}`, { headers }).then((r) => r.status);
    const post = (path: string, body: object) => fetch(`${url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: project, ...body }) }).then((r) => r.status);
    try {
      for (const p of ['/read?path=data/notes.txt', '/list?path=/data', '/read?path=src/link/notes.txt', '/read?path=src/../data/notes.txt', '/archive', '/archive?paths=src&paths=data', '/ARCHIVE']) expect(await get(p), p).toBe(403);
      expect(await post('/write', { path: '/data/peer-control.json', content: '{}' })).toBe(403);
      expect(await post('/write', { path: 'data/new/deep.txt', content: '' })).toBe(403);
      for (const items of [[{ from: 'data/notes.txt', to: 'a.txt' }], [{ from: 'src/a.ts', to: 'data/peer-control.json' }]]) expect(await post('/move', { items })).toBe(403);
      expect(await post('/trash', { paths: ['src', 'data'] })).toBe(403);
      expect(await fetch(`${url}/resolve?path=${encodeURIComponent(join(project, 'data', 'notes.txt'))}`).then((r) => r.status)).toBe(403);
      for (const p of ['/read?path=src/a.ts', '/list?path=/', '/archive?path=src/new', '/search?q=data']) expect(await get(p), p).toBe(200);
      expect(await get('/read?path=data/notes.txt', { 'x-local': '1' })).toBe(200);
    } finally {
      if (before === undefined) delete process.env.APP_USER_DATA;
      else process.env.APP_USER_DATA = before;
      await new Promise<void>((r) => server.close(() => r()));
      await rm(project, { recursive: true, force: true });
    }
  });
});

describe('protectedPaths', () => {
  it.runIf(process.platform === 'darwin')('refuses a folder named by its number on the disk, which opens but has no real path', async () => {
    const { stat, realpath } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { protectedPlaceOf } = await import('../server/protectedPaths.js');
    const s = await stat(tmpdir());
    const byNumber = `/.vol/${s.dev}/${s.ino}`;
    expect((await stat(byNumber)).ino).toBe(s.ino); // it opens
    await expect(realpath(byNumber)).rejects.toThrow();
    expect(await protectedPlaceOf(byNumber)).toBe('unknown');
    expect(await protectedPlaceOf(`${byNumber}/new-file`)).toBe('unknown');
  });

  it('leaves another AASC’s data out of a .zip for another device', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { listArchiveEntries } = await import('../server/fileTransfer.js');
    const { keepInRemoteZip } = await import('../server/protectedPaths.js');
    const dir = await mkdtemp(join(tmpdir(), 'aasc-zip-'));
    await mkdir(join(dir, 'app', 'data'), { recursive: true });
    for (const f of ['app/a.ts', 'app/data/server-config.json', 'app/data/sessions.db', 'app/owner.token.md']) await writeFile(join(dir, f), 'x');
    expect((await listArchiveEntries(dir, 100, keepInRemoteZip))!.map((e) => e.name).sort()).toEqual(['app/a.ts', 'app/owner.token.md']);
    await rm(dir, { recursive: true, force: true });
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
