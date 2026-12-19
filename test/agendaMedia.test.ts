// test/agendaMedia.test.ts — agenda task attachments (Dec 19 2026): the store, its routes, the phone allow-list.
import { mkdtemp, rm, readdir, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENDA_MEDIA_ORPHAN_TTL_MS, MAX_AGENDA_MEDIA_BYTES, MAX_AGENDA_MEDIA_DATA_URL_CHARS, MAX_AGENDA_MEDIA_PENDING_BYTES, MAX_AGENDA_MEDIA_PER_TASK,
  cleanFileName, createAgendaMediaRouter, createAgendaMediaStore, type AgendaMediaStore,
} from '../server/agendaMedia.js';
import { phoneRuleFor } from '../server/mobile/phoneProfile.js';

const TASK = '11111111-2222-4333-8444-555555555555';
const png = `data:image/png;base64,${Buffer.from('fake png bytes').toString('base64')}`;
const html = `data:text/html;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;

let dir: string;
let clock: number;
let store: AgendaMediaStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agenda-media-'));
  clock = 1_000_000;
  store = createAgendaMediaStore({ db: new DatabaseSync(':memory:') as unknown as Database.Database, dir: join(dir, 'agenda-media'), now: () => clock });
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('agenda media store', () => {
  it('keeps an image as an inline file named by its id and type, mode 600', async () => {
    const r = store.save(TASK, 'shot.png', png);
    if (!r.ok) throw new Error(r.error);
    expect(r.item).toMatchObject({ taskId: TASK, name: 'shot.png', mime: 'image/png', inline: true });
    expect(r.item.url).toBe(`/api/agenda-media/${r.item.id}.png`);
    const files = await readdir(join(dir, 'agenda-media'));
    expect(files).toEqual([`${r.item.id}.png`]);
    expect((await stat(join(dir, 'agenda-media', files[0]))).mode & 0o777).toBe(0o600);
    expect(store.list()).toHaveLength(1);
  });

  it('takes any other file as a download, never inline', () => {
    const r = store.save(TASK, 'page.html', html);
    if (!r.ok) throw new Error(r.error);
    expect(r.item.inline).toBe(false);
    expect(store.resolve(`${r.item.id}.html`)).toMatchObject({ inline: false, name: 'page.html' });
    const svg = store.save(TASK, 'x.svg', `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`);
    expect(svg.ok && svg.item.inline).toBe(false);
  });

  it('refuses an empty or unreadable file, a bad task id, an oversize file and the 21st file', () => {
    expect(store.save(TASK, 'a', 'not a data url')).toEqual({ ok: false, error: 'invalid-data-url' });
    expect(store.save(TASK, 'a', 'data:text/plain;base64,')).toEqual({ ok: false, error: 'invalid-data-url' });
    expect(store.save('../etc', 'a', png)).toEqual({ ok: false, error: 'bad-task' });
    const big = `data:application/octet-stream;base64,${Buffer.alloc(MAX_AGENDA_MEDIA_BYTES + 1).toString('base64')}`;
    expect(store.save(TASK, 'big.bin', big)).toEqual({ ok: false, error: 'too-large' });
    for (let i = 0; i < MAX_AGENDA_MEDIA_PER_TASK; i++) expect(store.save(TASK, `f${i}.png`, png).ok).toBe(true);
    expect(store.save(TASK, 'one more.png', png)).toEqual({ ok: false, error: 'too-many' });
  });

  it('cleans names: no folders, quotes or control characters', () => {
    expect(cleanFileName('../../etc/passwd')).toBe('passwd');
    expect(cleanFileName('C:\\x\\"evil"\u0007.txt')).toBe('evil.txt');
    expect(cleanFileName('   ')).toBe('file');
  });

  it('resolves only its own id shapes', () => {
    const r = store.save(TASK, 'shot.png', png);
    if (!r.ok) throw new Error(r.error);
    expect(store.resolve(`${r.item.id}.png`)).not.toBeNull();
    expect(store.resolve(r.item.id)).not.toBeNull();
    expect(store.resolve('../secret')).toBeNull();
    expect(store.resolve(`${r.item.id}/../x`)).toBeNull();
  });

  it('sweeps files whose task is gone once past the hour, and keeps the rest', async () => {
    const kept = store.save(TASK, 'kept.png', png);
    const draft = store.save('22222222-2222-4333-8444-555555555555', 'draft.png', png);
    if (!kept.ok || !draft.ok) throw new Error('save');
    const exists = (id: string) => id === TASK;
    expect(store.sweep(exists)).toBe(0); // too young
    clock += AGENDA_MEDIA_ORPHAN_TTL_MS + 1;
    expect(store.sweep(exists)).toBe(1);
    expect(store.list().map((m) => m.id)).toEqual([kept.item.id]);
    expect(await readdir(join(dir, 'agenda-media'))).toEqual([`${kept.item.id}.png`]);
  });

  it('refuses an oversize body before decoding it', () => {
    expect(store.save(TASK, 'big', `data:image/png;base64,${'A'.repeat(MAX_AGENDA_MEDIA_DATA_URL_CHARS + 1)}`)).toEqual({ ok: false, error: 'too-large' });
  });

  it('caps files for tasks that do not exist yet', () => {
    const exists = new Set<string>();
    const capped = createAgendaMediaStore({
      db: new DatabaseSync(':memory:') as unknown as Database.Database, dir: join(dir, 'capped'), taskExists: (id) => exists.has(id),
    });
    const chunk = `data:application/octet-stream;base64,${Buffer.alloc(MAX_AGENDA_MEDIA_BYTES).toString('base64')}`;
    const pendingFits = Math.floor(MAX_AGENDA_MEDIA_PENDING_BYTES / MAX_AGENDA_MEDIA_BYTES);
    for (let i = 0; i < pendingFits; i++) expect(capped.save(`draft-${i}`, 'x.bin', chunk).ok).toBe(true);
    expect(capped.save('draft-more', 'x.bin', chunk)).toEqual({ ok: false, error: 'full' });
    exists.add(TASK);
    expect(capped.save(TASK, 'x.bin', chunk).ok).toBe(true); // a real task's files are not pending
  });

  it('serves a file only under its own extension', () => {
    const r = store.save(TASK, 'shot.png', png);
    if (!r.ok) throw new Error(r.error);
    expect(store.resolve(`${r.item.id}.html`)).toBeNull();
  });

  it('removes one file', async () => {
    const r = store.save(TASK, 'shot.png', png);
    if (!r.ok) throw new Error(r.error);
    expect(store.remove(r.item.id)).toBe(true);
    expect(store.remove(r.item.id)).toBe(false);
    expect(await readdir(join(dir, 'agenda-media'))).toEqual([]);
  });
});

describe('agenda media routes', () => {
  let server: Server;
  let base: string;
  let changes: number;
  beforeEach(async () => {
    changes = 0;
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use('/api', createAgendaMediaRouter(() => store, () => { changes++; }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  const upload = (name: string, dataUrl: string, task = TASK) =>
    fetch(`${base}/agenda/${task}/media`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, dataUrl }) });

  it('uploads, lists, serves an image inline and removes it, announcing each change', async () => {
    const res = await upload('shot.png', png);
    expect(res.status).toBe(200);
    const item = (await res.json()).data;
    expect(changes).toBe(1);
    expect((await (await fetch(`${base}/agenda-media`)).json()).data).toHaveLength(1);
    const file = await fetch(`${base}${item.url.slice(4)}`);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('image/png');
    expect(file.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(file.headers.get('x-content-type-options')).toBe('nosniff');
    expect(file.headers.get('content-security-policy')).toMatch(/sandbox/);
    expect((await fetch(`${base}/agenda-media/${item.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(changes).toBe(2);
    expect((await fetch(`${base}${item.url.slice(4)}`)).status).toBe(404);
  });

  it('serves any other file as a download, never as HTML', async () => {
    const item = (await (await upload('page.html', html)).json()).data;
    const file = await fetch(`${base}${item.url.slice(4)}`);
    expect(file.headers.get('content-type')).toBe('application/octet-stream');
    expect(file.headers.get('content-disposition')).toMatch(/^attachment; filename="page.html"/);
  });

  it('encodes any name safely in the download header', async () => {
    const item = (await (await upload("it's (final)*!.txt", `data:text/plain;base64,${Buffer.from('hi').toString('base64')}`)).json()).data;
    const file = await fetch(`${base}${item.url.slice(4)}`);
    expect(file.headers.get('content-disposition')).toBe(`attachment; filename="it's (final)*!.txt"; filename*=UTF-8''it%27s%20%28final%29%2A%21.txt`);
  });

  it('refuses a malformed body, a bad task id and an unknown file', async () => {
    expect((await fetch(`${base}/agenda/${TASK}/media`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":1}' })).status).toBe(400);
    expect((await upload('a.png', png, 'bad%2Fid')).status).toBe(400);
    expect((await fetch(`${base}/agenda-media/${'a'.repeat(32)}.png`)).status).toBe(404);
    expect(changes).toBe(0);
  });
});

describe('phone allow-list', () => {
  // Dec 19 2026 (plan Part D): a phone also adds and removes attachments, through the upload rule and a
  // strict media id; test/phoneAgendaMedia.test.ts covers those routes end to end.
  it('lets a paired phone read, add and remove attachments by id, and nothing else', () => {
    expect(phoneRuleFor('GET', '/agenda-media')).toBe('allow');
    expect(phoneRuleFor('GET', `/agenda-media/${'a'.repeat(32)}.png`)).toBe('allow');
    expect(phoneRuleFor('GET', `/agenda-media/${'a'.repeat(32)}`)).toBe('allow');
    expect(phoneRuleFor('GET', '/agenda-media/../db')).toBeNull();
    expect(phoneRuleFor('DELETE', `/agenda-media/${'a'.repeat(32)}`)).toBe('allow');
    expect(phoneRuleFor('DELETE', '/agenda-media/../db')).toBeNull();
    expect(phoneRuleFor('POST', `/agenda/${TASK}/media`)).toBe('upload');
  });
});
