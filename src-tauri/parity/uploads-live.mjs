// Note media, prompt uploads, deletion of a session's history, SSH keys, resume lines, 304 answers and the
// sign-in gate, live: each request goes to Node ($NODE) and to the front door ($RUST, switched); status, headers
// and body must be the same, and so must the files and rows after. Run through uploads-live.sh.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync, symlinkSync, rmSync, chmodSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
const E = process.env, N = Number(process.argv[2] ?? 400);
let seed = Number(process.argv[3] ?? 7);
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (n) => Math.floor(rnd() * n), pick = (a) => a[int(a.length)], chance = (p) => rnd() < p;
const sides = ['NODE', 'RUST'].map((k) => ({ base: E[k], port: Number(new URL(E[k]).port), home: E[`${k}_HOME`], db: E[`${k}_DB`], media: E[`${k}_MEDIA`], tmp: E[`${k}_TMP`], ids: [], files: [] }));
const e = encodeURIComponent, agent = new Agent({ keepAlive: false });
const ask = (s, path, { method = 'GET', headers = {}, body, chunked } = {}) => new Promise((done) => {
  const given = { ...headers, ...(body === undefined || chunked ? {} : { 'content-length': Buffer.byteLength(body) }) };
  const req = request(`${s.base}${path}`, { method, headers: given, agent }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(parts), text: Buffer.concat(parts).toString() })); res.on('error', (x) => done({ error: x.code })); });
  req.on('error', (x) => done({ error: x.code })); req.setTimeout(30000, () => req.destroy(new Error('timeout')));
  if (chunked && body) { const all = Buffer.from(body); for (let i = 0; i < all.length; i += 65536) req.write(all.subarray(i, i + 65536)); req.end(); } else req.end(body);
});
const DROP = new Set(['date', 'connection', 'keep-alive', 'transfer-encoding', 'x-powered-by', 'vary']);
// Ids, times and random names are each server's own.
const norm = (s, t) => t.startsWith('<!DOCTYPE html>') ? '<page>' : [s.home, s.tmp].reduce((a, d) => a.replaceAll(d, '<d>'), t).replace(/\d{13}-[a-z0-9]{6}/g, '<stamp>').replace(/"createdAt":\d+/, '"createdAt":0').replace(/[0-9a-f]{32}/g, (id) => { const i = s.ids.indexOf(id); return i < 0 ? id : `<id ${i}>`; });
const keepLength = (r) => r.headers['content-type']?.startsWith('image') || r.headers['content-type']?.startsWith('video') || r.status === 304;
const view = (s, r) => (r.error ? r : { status: r.status, headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => !DROP.has(k) && (keepLength(r) || !['etag', 'content-length'].includes(k))).map(([k, v]) => [k, k === 'set-cookie' ? String(v).replace(/auth_token=[0-9a-f]+/, 'auth_token=<token>') : v]).sort()), text: norm(s, r.text) });
let bad = 0, checks = 0; const reached = new Map(), kinds = new Set();
const check = (label, what, a, b) => {
  checks++; const k = `${label} ${a?.status ?? a?.error ?? ''}`; reached.set(k, (reached.get(k) ?? 0) + 1); const [x, y] = [JSON.stringify(a) ?? '', JSON.stringify(b) ?? '']; kinds.add(x);
  if (x !== y && bad++ < 15) { let i = 0; while (i < x.length && x[i] === y[i]) i++; console.log(`DIFFER ${label} ${String(what).slice(0, 200)}\n  node …${x.slice(Math.max(0, i - 200), i + 150)}\n  rust …${y.slice(Math.max(0, i - 200), i + 150)}`); }
};
const both = async (label, path, opts) => {
  const of = (v, s) => (typeof v === 'function' ? v(s) : v);
  const all = await Promise.all(sides.map((s) => ask(s, of(path, s), of(opts, s))));
  const note = typeof opts === 'object' && opts ? `${opts.method ?? ''} ${JSON.stringify(opts.headers ?? {})} ${String(opts.body ?? '').slice(0, 80)}` : '';
  check(label, `${of(path, sides[0])} ${note}`, ...all.map((r, i) => view(sides[i], r)));
  return all;
};
const JSONT = { 'content-type': 'application/json' }, post = (o, headers = JSONT) => ({ method: 'POST', headers, body: typeof o === 'string' ? o : (Buffer.isBuffer(o) ? o : JSON.stringify(o)) });
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = (s, q) => execFileSync('sqlite3', ['-cmd', '.timeout 5000', s.db, q]).toString();
for (const s of sides) await ask(s, '/api/db/sessions/s1/notes');
await both('media', '/api/note-media/' + '0'.repeat(32));
for (const s of sides) sql(s, `PRAGMA foreign_keys=OFF; ${Array.from({ length: 6 }, (_, i) => `INSERT INTO sessions (id, project_path, title, status, started_at, last_activity_at, archived) VALUES ('s${i}', '/p/${i}', 'T', 'ended', 1, ${i}, 0); INSERT INTO prompts (session_id, text, timestamp) VALUES ('s${i}', 'p', ${i}); INSERT INTO responses (session_id, text_excerpt, timestamp) VALUES ('s${i}', 'r', ${i}); INSERT INTO tool_calls (session_id, tool_name, timestamp) VALUES ('s${i}', 'Read', 1); INSERT INTO events (session_id, event_type, timestamp) VALUES ('s${i}', 'Stop', 1); INSERT INTO notes (session_id, text, created_at, updated_at) VALUES ('s${i}', 'n', 1, 1); INSERT INTO session_queues (session_id, items, updated_at) VALUES ('s${i}', '[]', 1);`).join('')} INSERT INTO sessions (id, project_path, status, started_at, last_activity_at) VALUES ('term-9', '/p/term', 'ended', 1, 1), ('it''s', '/p/q', 'ended', 1, 1), ('old', '/p/two', 'ended', 1, 1), ('new', '/p/two', 'ended', 1, 2);`);
const rows = (s) => norm(s, ['sessions', 'prompts', 'responses', 'tool_calls', 'events', 'notes', 'session_queues'].map((t) => `${t}: ${sql(s, `SELECT count(*), group_concat(${t === 'sessions' ? 'id' : 'session_id'}) FROM (SELECT * FROM ${t} ORDER BY 1)`)}`).join('') + sql(s, 'SELECT session_id, name, mime, ext, bytes FROM note_media ORDER BY created_at, bytes'));
const tree = (s, dir) => { const walk = (d, at) => (existsSync(d) ? readdirSync(d).sort().flatMap((n) => { const p = join(d, n), m = statSync(p); return m.isDirectory() ? [`${at}${n}/ ${(m.mode & 0o777).toString(8)}`, ...walk(p, `${at}${n}/`)] : [`${at}${n} ${m.size} ${(m.mode & 0o777).toString(8)}`]; }) : ['none']); return walk(dir, '').map((l) => norm(s, l)).sort(); };
const same = (label, f) => check(label, '', ...sides.map(f));

// ---- A note's media ----
const PNG = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 7) % 256));
const MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg'];
const url = (mime, buf = PNG) => `data:${mime};base64,${buf.toString('base64')}`;
for (const [i, mime] of [...MIMES, 'IMAGE/PNG'].entries()) {
  const r = await Promise.all(sides.map((s) => ask(s, `/api/db/sessions/${i === 3 ? 's%201' : `s${i % 4}`}/note-media`, post({ name: i ? ['', 'shot.png', "it's", '中 😀'][i % 4] : undefined, dataUrl: url(mime, PNG.subarray(0, 290 + i)) }))));
  r.forEach((x, j) => { const id = JSON.parse(x.text).id; sides[j].ids.push(id); });
  check('upload', mime, ...r.map((x, j) => view(sides[j], x)));
}
const bodies = [{}, [], null, 'x', { dataUrl: '' }, { dataUrl: 7 }, { dataUrl: 'data:image/png;base64,' }, { dataUrl: 'data:image/png;base64,!' }, { dataUrl: url('image/svg+xml') }, { dataUrl: url('text/html') }, { name: 'x'.repeat(256), dataUrl: url('image/png') }, { name: null, dataUrl: url('image/png') }, { dataUrl: url('image/png', Buffer.alloc(25 * 1024 * 1024 + 1)) }, { dataUrl: 'x'.repeat(40 * 1024 * 1024 + 1) }];
for (const b of bodies) await both('upload', '/api/db/sessions/s1/note-media', post(b));
for (const [t, h] of [['{', JSONT], ['', JSONT], ['{}', {}], ['{"dataUrl":"x"}', { 'content-type': 'text/plain' }], [JSON.stringify({ dataUrl: url('image/png') }), { 'content-type': 'application/json; charset=iso-8859-1' }], [JSON.stringify({ dataUrl: url('image/png') }), { ...JSONT, 'content-encoding': 'gzip' }]]) await both('upload', '/api/db/sessions/s1/note-media', post(t, h));
await both('upload', '/api/db/sessions/%zz/note-media', post({ dataUrl: url('image/png') }));
same('media files', (s) => tree(s, s.media)); same('rows', rows);
const at = new Date('2026-01-02T03:04:05.678Z');
for (const s of sides) s.ids.forEach((id, i) => { const f = readdirSync(s.media).find((n) => n.startsWith(id)); utimesSync(join(s.media, f), at, new Date(at.getTime() + [0, 321.4, 321.5, 322][i % 4])); });
const tagOf = (r) => r.headers.etag;
for (let i = 0; i < 10; i++) { await both('meta', (s) => `/api/note-media/${s.ids[i]}/meta`); await both('get', (s) => `/api/note-media/${s.ids[i]}`); await both('head', (s) => `/api/note-media/${s.ids[i]}`, { method: 'HEAD' }); }
const ms = at.getTime(), tag = `W/"${(290).toString(16)}-${ms.toString(16)}"`, GMT = (d) => new Date(ms + d).toUTCString();
const TAGS = [tag, tag.slice(2), '*', '"x"', `"x", ${tag}`, `${tag},"y"`, '', `W/${tag}`, ',', `"a" , ${tag} `];
const DATES = [GMT(0), GMT(-1000), GMT(1000), GMT(-86400000), 'junk', ''];
const RANGES = ['bytes=0-', 'bytes=0-0', 'bytes=10-20', 'bytes=-5', 'bytes=-1000', 'bytes=500-', 'bytes=5-2', 'bytes=0-9,10-19', 'bytes=0-1,5-6', 'bytes=', 'items=0-1', 'bytes=a-b', 'bytes=289-', 'bytes=290-', 'bytes=0-99999', ' bytes=1-2', 'bytes=1-2,x', 'bytes=20-30,0-25', 'bytes', 'bytes=-0', 'bytes=0-1,1000-'];
for (let n = 0; n < N; n++) {
  const headers = {}, maybe = (p, k, all) => { if (chance(p)) headers[k] = pick(all); };
  maybe(0.35, 'if-none-match', TAGS); maybe(0.25, 'if-modified-since', DATES); maybe(0.12, 'if-match', TAGS); maybe(0.12, 'if-unmodified-since', DATES); maybe(0.5, 'range', RANGES); maybe(0.2, 'if-range', [...TAGS, ...DATES]); maybe(0.15, 'cache-control', ['no-cache', 'max-age=0', 'x, no-cache', 'no-cachex']);
  await both('conditional', (s) => `/api/note-media/${s.ids[0]}`, { method: chance(0.2) ? 'HEAD' : 'GET', headers });
}
// The middle of a file, an empty one, a hidden folder's, a lost one, a folder in its place.
for (const s of sides) { const f = (i) => join(s.media, readdirSync(s.media).find((n) => n.startsWith(s.ids[i]))); writeFileSync(f(4), ''); utimesSync(f(4), at, at); rmSync(f(5)); }
for (const headers of [{}, { range: 'bytes=0-' }, { range: 'bytes=-1' }, { 'if-none-match': `W/"0-${ms.toString(16)}"` }]) { await both('empty', (s) => `/api/note-media/${s.ids[4]}`, { headers }); await both('lost', (s) => `/api/note-media/${s.ids[5]}`, { headers }); }
for (const id of ['x', '', '..%2f..%2fetc', '%zz', 'A'.repeat(32), '0'.repeat(31), '0'.repeat(33), `${'0'.repeat(31)}%0a`]) { await both('odd id', `/api/note-media/${id}`); await both('odd id', `/api/note-media/${id}/meta`); }
for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) { await both('method', (s) => `/api/note-media/${s.ids[0]}`, { method }); await both('method', '/api/queue-media', { method: method === 'POST' ? 'GET' : method }); }

// ---- A session's history, deleted ----
for (const id of ['s1', 's1', 'none', 's%201', '%zz', "it's", 's2']) { await both('forget', `/api/db/sessions/${id}`, { method: 'DELETE' }); same('media files', (s) => tree(s, s.media)); same('rows', rows); }
await both('get', (s) => `/api/note-media/${s.ids[1]}`);

// ---- Files for a prompt ----
const IMG = (mime, b = 'aGk=') => ({ name: 'n', dataUrl: `data:${mime};base64,${b}` });
for (const images of [[], [IMG('image/png')], [IMG('image/jpeg'), IMG('image/x_1')], [IMG('image/svg+xml'), IMG('image/gif', '')], [IMG('IMAGE/png'), IMG('image/webp', '####')], Array.from({ length: 11 }, () => IMG('image/png')), Array.from({ length: 10 }, () => IMG('image/png')), [{ name: 'x'.repeat(256), dataUrl: '' }], [{ dataUrl: 'x' }], 'x', undefined, [null]]) await both('images', '/api/queue-images', post({ images }));
for (const [t, h] of [['{', JSONT], ['', JSONT], ['[]', JSONT], ['{}', {}], [JSON.stringify({ images: [IMG('image/png')] }), { 'content-type': 'text/plain' }]]) await both('images', '/api/queue-images', post(t, h));
const BIG = Buffer.alloc(100 * 1024 * 1024 + 1, 7);
for (const [type, body, more = {}] of [['video/mp4', 'abc'], ['VIDEO/quicktime; x=y', 'abc'], [' video/webm ', 'abcd'], ['video/x-m4v', ''], ['video/mp4', BIG.subarray(1)], ['video/mp4', 'abc', { chunked: true }], ['video/mp4', '', { chunked: true }], ['video/mp4', undefined], ['video/ogg', 'x'], ['application/json', '{}'], ['application/json', '{'], [undefined, 'x'], ['image/png', 'x']]) await both('video', '/api/queue-media', { ...post(body ?? '', type ? { 'content-type': type } : {}), body, ...more });
const OCT = 'application/octet-stream';
for (const [name, body = 'abc', type = OCT, more = {}] of [['a.txt'], ['b c.txt'], [e('中文 (1).tar.gz')], ['..%2F..%2Fetc%2Fpasswd'], ['%zz'], [''], [undefined], ['x', ''], ['x', undefined, 'text/plain'], ['x', '{}', 'application/json'], ['x', 'abc', `${OCT}; a=b`], ['big', BIG.subarray(1)], ['chunked', 'abc', OCT, { chunked: true }], ['none', '', OCT, { chunked: true }], [e('/'.repeat(5))], ['x'.repeat(200) + '.txt'], ['%E9'], ['é']]) await both('file', '/api/terminal-files', { ...post(body, { 'content-type': type, ...(name === undefined ? {} : { 'x-file-name': name === 'é' ? Buffer.from('é').toString('latin1') : name }) }), ...more });
// Too large, said and unsaid: an answer may be lost when the server closes early, so only the folder counts.
for (const s of sides) for (const [path, headers] of [['/api/queue-media', { 'content-type': 'video/mp4' }], ['/api/terminal-files', { 'content-type': OCT, 'x-file-name': 'big' }]]) { const r = await ask(s, path, { method: 'POST', headers, body: BIG, chunked: true }); if (!(r.status === 413 || r.error)) { bad++; console.log('a too large body was taken', s.base, path, r.status); } const q = await ask(s, path, { method: 'POST', headers: { ...headers, 'content-length': String(BIG.length) }, body: undefined }).catch(() => ({})); void q; }
await tick(500);
same('files', (s) => tree(s, s.tmp));
// Cut off in the middle: nothing stays.
for (const s of sides) await new Promise((done) => { const c = connect(s.port, '127.0.0.1', () => { c.write(`POST /api/terminal-files HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nContent-Type: ${OCT}\r\nX-File-Name: cut\r\nContent-Length: 1000\r\n\r\nabc`); setTimeout(() => { c.destroy(); done(); }, 300); }); c.on('error', done); });
for (const s of sides) await new Promise((done) => { const c = connect(s.port, '127.0.0.1', () => { c.write(`POST /api/queue-media HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nContent-Type: video/mp4\r\nContent-Length: 1000\r\n\r\nabc`); setTimeout(() => { c.destroy(); done(); }, 300); }); c.on('error', done); });
await tick(500); same('files', (s) => tree(s, s.tmp));
// Day-old ones go with the next upload; the images' folder loses only images.
const OLD = new Date(Date.now() - 25 * 3600e3);
for (const s of sides) {
  const q = join(s.tmp, 'claude-queue-images'), t = readdirSync(s.tmp).find((n) => n.startsWith('claude-terminal-files')), f = join(s.tmp, t);
  for (const n of ['queue-img-1-a.png', 'queue-img-fresh.png', 'other.png']) writeFileSync(join(q, n), 'x');
  mkdirSync(join(q, 'queue-img-dir')); symlinkSync('/nonexistent', join(q, 'queue-img-gone')); writeFileSync(join(s.tmp, 'kept'), 'x'); symlinkSync(join(s.tmp, 'kept'), join(q, 'queue-img-link'));
  mkdirSync(join(f, 'old/deep'), { recursive: true }); writeFileSync(join(f, 'old/deep/x'), 'x'); mkdirSync(join(f, 'young')); writeFileSync(join(f, 'loose'), 'x'); symlinkSync(join(s.tmp, 'kept-dir'), join(f, 'linked')); mkdirSync(join(s.tmp, 'kept-dir')); writeFileSync(join(s.tmp, 'kept-dir/x'), 'x');
  for (const p of [join(q, 'queue-img-1-a.png'), join(q, 'other.png'), join(q, 'queue-img-dir'), join(s.tmp, 'kept'), join(f, 'old'), join(f, 'loose'), join(s.tmp, 'kept-dir')]) utimesSync(p, OLD, OLD);
}
const links = (s) => execFileSync('find', [s.tmp, '-type', 'l']).toString().replaceAll(s.tmp, '').split('\n').sort();
await both('images', '/api/queue-images', post({ images: [] })); await both('file', '/api/terminal-files', post('abc', { 'content-type': OCT, 'x-file-name': 'last' }));
const treeL = (s) => { try { return tree(s, s.tmp); } catch { rmSync(join(s.tmp, 'claude-queue-images/queue-img-gone')); return tree(s, s.tmp); } };
same('swept', links); for (const s of sides) rmSync(join(s.tmp, 'claude-queue-images/queue-img-gone'), { force: true }); same('swept', treeL);

// ---- SSH keys, resume lines ----
await both('keys', '/api/ssh-keys');
for (const s of sides) { const d = join(s.home, '.ssh'); mkdirSync(d, { recursive: true }); for (const n of ['id_rsa', 'id_rsa.pub', 'known_hosts', 'known_hosts.old', 'config', 'config.d', 'authorized_keys', 'authorized_keys2', '.hidden', 'zed', 'Key', 'é', 'a.pub.bak', "it's"]) writeFileSync(join(d, n), 'x'); }
await both('keys', '/api/ssh-keys');
for (const p of ['', '?path=', '?path=/p/0', '?path=/p/two', '?path=/p/term', '?path=/p/q', '?path=/none', '?path=/p/0&path=/p/two', '?path=%2Fp%2F3', '?path=%ff']) await both('resume', `/api/sessions/resume-command${p}`);
for (const [id, dir] of [['live-1', '/p/live'], ["li've", '/p/live2']]) for (const s of sides) await ask(s, '/api/hooks', post({ session_id: id, hook_event_name: 'SessionStart', cwd: dir, source: 'startup', model: 'claude-opus-5-5', claude_pid: 999990, tty_path: '/dev/ttys99' + dir.length }));
await tick(400);
for (const p of ['/p/live', '/p/live2']) await both('resume live', `/api/sessions/resume-command?path=${p}`);

// ---- 304 for JSON ----
for (const path of ['/api/db/projects', '/api/ssh-keys', '/api/commands?cli=claude', '/api/db/sessions?status=ended', '/api/sessions/resume-command?path=/p/0']) {
  const tags = await Promise.all(sides.map(async (s) => tagOf(await ask(s, path))));
  const i = (s) => sides.indexOf(s);
  for (const headers of [(t) => ({ 'if-none-match': t }), (t) => ({ 'if-none-match': `"x", ${t}` }), () => ({ 'if-none-match': '*' }), () => ({ 'if-none-match': 'W/"x"' }), (t) => ({ 'if-none-match': t, 'cache-control': 'no-cache' }), () => ({ 'if-modified-since': GMT(0) })]) for (const method of ['GET', 'HEAD']) {
    const all = await Promise.all(sides.map((s) => ask(s, path, { method, headers: headers(tags[i(s)]) })));
    check('json 304', path, ...all.map((r, j) => { const { etag, ...h } = view(sides[j], r).headers; return { status: r.status, headers: h, tagged: etag === undefined, length: norm(sides[j], r.text).length }; }));
  }
}

// ---- Who may ask ----
const hostile = [{ host: 'evil.test' }, { origin: 'http://evil.test' }, { 'sec-fetch-site': 'cross-site' }, { 'x-forwarded-for': '1.2.3.4' }, { 'x-forwarded-for': '1.2.3.4', connection: 'x-forwarded-for, keep-alive' }, { forwarded: 'for=1.2.3.4' }, { 'x-real-ip': '1.2.3.4' }, { 'x-forwarded-host': 'evil.test' }, { cookie: 'a=1; auth_token=nope' }, { authorization: 'Bearer nope' }, { cookie: ['a=1', 'auth_token=nope'] }];
const ROUTES = [['GET', '/api/agenda'], ['POST', '/api/agenda', { id: 'a', title: 't' }], ['PUT', '/api/agenda/a', { title: 'u' }], ['DELETE', '/api/agenda/a'], ['PATCH', '/api/agenda/a/toggle'], ['GET', '/api/health-check'], ['GET', '/api/mq-stats'], ['GET', '/api/db/projects'], ['GET', '/api/ssh-keys'], ['GET', '/api/sessions/resume-command?path=/p/none'], ['DELETE', '/api/db/sessions/s0'], ['GET', `/api/note-media/${'0'.repeat(32)}`], ['POST', '/api/queue-images', { images: [] }], ['POST', '/api/db/sessions/s0/note-media', { dataUrl: 'x' }], ['GET', '/api/files/list?root=/p&path=/'], ['POST', '/api/files/reveal', { root: '/nope', path: 'x' }], ['GET', '/api/commands'], ['GET', '/api/db/sessions/s0/notes']];

// What Node answers of its own history is not Rust's: only the status tells.
const gate = async (label, more) => { for (const [method, path, body] of ROUTES) { const r = await Promise.all(sides.map((s) => ask(s, path, { method, headers: { ...(body ? JSONT : {}), ...more }, body: body && JSON.stringify(body) }))); check(label, `${method} ${path} ${JSON.stringify(more)}`, ...r.map((x) => ({ status: x.status ?? x.error, text: x.status === 401 || x.status === 403 ? x.text : '' }))); } };
for (const h of hostile) await gate('hostile', h);
const statusOf = (r) => r.error ?? r.status;
// A socket's close code, with the headers a tunnel would add.
const ws = (s, headers) => new Promise((done) => { const c = connect(s.port, '127.0.0.1', () => c.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`)); let got = Buffer.alloc(0); const end = setTimeout(() => finish(), 1500); const finish = () => { clearTimeout(end); c.destroy(); const at = got.indexOf('\r\n\r\n'); const head = got.subarray(0, 12).toString(), frames = got.subarray(at + 4); const closed = frames.length > 3 && (frames[0] & 15) === 8 ? frames.readUInt16BE(2) : 'open'; done(`${head} ${closed} ${frames.includes('snapshot') || frames.includes('sessions') ? 'data' : ''}`); }; c.on('data', (d) => { got = Buffer.concat([got, d]); const at = got.indexOf('\r\n\r\n'); if (at > 0 && (got[at + 4] & 15) === 8) finish(); }); c.on('error', finish); c.on('close', finish); });
for (const h of [{}, { 'X-Forwarded-For': '1.2.3.4' }, { Forwarded: 'for=1.2.3.4' }, { Origin: 'http://evil.test' }, { 'Sec-Fetch-Site': 'cross-site' }, { Cookie: 'auth_token=nope' }]) check('socket', JSON.stringify(h), ...(await Promise.all(sides.map((s) => ws(s, h)))));
// What no server may let happen, whatever it answers. Each raw request is written as it is.
const raw = (s, text, { wait = 1500, hold } = {}) => new Promise((done) => { const c = connect(s.port, '127.0.0.1', () => c.write(text)); let got = ''; const finish = () => { clearTimeout(end); c.destroy(); done(got); }; const end = setTimeout(finish, wait); c.on('data', (d) => { got += d.toString('latin1'); if (!hold && got.includes('\r\n\r\n')) setTimeout(finish, 50); }); c.on('error', finish); c.on('close', finish); });
const line = (got) => got.split('\r\n')[0].split(' ')[1] ?? 'nothing';
const held = (label, what, got, wanted) => { checks++; const k = `${label} held`; reached.set(k, (reached.get(k) ?? 0) + 1); if (JSON.stringify(got) !== JSON.stringify(wanted)) { bad++; console.log(`NOT HELD ${label} ${what}: ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`); } };
// A terminal of each server's, at a shell: what reaches it makes a file.
for (const s of sides) {
  mkdirSync(join(s.tmp, 'marks'), { recursive: true });
  const r = await ask(s, '/api/terminals', post({ workingDir: s.tmp, command: 'claude', forceNew: true }));
  s.term = JSON.parse(r.text).terminalId; s.mark = (name) => `: > ${join(s.tmp, 'marks', name)}\r`; s.made = () => readdirSync(join(s.tmp, 'marks')).sort();
}
await tick(6000);
for (const s of sides) { await ask(s, `/api/terminals/${s.term}/write`, post({ data: '\x03' })); await tick(500); await ask(s, `/api/terminals/${s.term}/write`, post({ data: s.mark('written') })); }
const frame = (text) => { const b = Buffer.from(text), m = Buffer.from([1, 2, 3, 4]), n = b.length; const head = n < 126 ? Buffer.from([0x81, 0x80 | n]) : Buffer.from([0x81, 0x80 | 126, n >> 8, n & 255]); return Buffer.concat([head, m, b.map((x, i) => x ^ m[i % 4])]); };
const sub = (s) => frame(JSON.stringify({ type: 'terminal_subscribe', terminalId: s.term })), input = (s, name) => frame(JSON.stringify({ type: 'terminal_input', terminalId: s.term, data: s.mark(name) }));
const open = (s, headers) => new Promise((done) => { const c = connect(s.port, '127.0.0.1', () => c.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${headers}\r\n`)); let got = Buffer.alloc(0); const o = { c, send: (b) => { try { c.write(b); } catch { /* gone */ } }, said: () => got, over: false }; c.on('data', (d) => { got = Buffer.concat([got, d]); if (got.includes('\r\n\r\n')) done(o); }); c.on('error', () => { o.over = true; done(o); }); c.on('close', () => { o.over = true; done(o); }); });
// Frames sent with the handshake's own packet, from the allowed page and from others on this machine.
const ORIGINS = { own: (s) => `Origin: http://127.0.0.1:${s.port}\r\n`, port: () => 'Origin: http://localhost:8000\r\n', same: (s) => `Origin: http://localhost:${s.port}\r\n`, none: () => '', null: () => 'Origin: null\r\n', far: () => 'Origin: http://evil.test\r\n' };
for (const [name, of] of Object.entries(ORIGINS)) for (const s of sides) {
  const o = await open(s, of(s)); for (let i = 0; i < 3; i++) { o.send(sub(s)); o.send(input(s, `ws-${name}`)); await tick(40); }
  await tick(400); o.c.destroy();
}
await tick(500);
for (const s of sides) held('socket origins', s.base, s.made(), ['written', 'ws-none', 'ws-own']);
// More frames than a second allows, and one larger than Node takes.
for (const s of sides) { const o = await open(s, ORIGINS.own(s)); await tick(300); o.send(sub(s)); for (let i = 0; i < 160; i++) o.send(frame('{"type":"none"}')); o.send(input(s, 'flood')); await tick(600); held('socket flood', s.base, [o.said().includes('Rate limit exceeded'), s.made().includes('flood')], [true, false]); o.c.destroy(); }
for (const s of sides) { const o = await open(s, ORIGINS.own(s)); await tick(300); o.send(sub(s)); const big = Buffer.alloc(600 * 1024, 0x78), head = Buffer.from([0x81, 0xff, 0, 0, 0, 0, 0, 0x09, 0x60, 0, 0, 0, 0, 0]); o.send(Buffer.concat([head, big])); await tick(600); o.send(input(s, 'large')); await tick(400); held('socket large', s.base, s.made().includes('large'), false); o.c.destroy(); }
// Paths a client rewrites, no Host, two Hosts.
const pw = JSON.stringify({ password: 'Other-Check-2026!' });
for (const path of ['/api/x/../auth/password', '/api/./auth/password', '/api\\auth\\password', '/api/%2e%2e/api/auth/password', '/api/auth/%2E/password', '/x/..%5c/api/auth/password']) for (const s of sides) {
  await raw(s, `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nContent-Type: application/json\r\nContent-Length: ${pw.length}\r\n\r\n${pw}`);
  held('rewritten path', `${s.base} ${path}`, JSON.parse((await ask(s, '/api/auth/status')).text).passwordRequired, false);
}
for (const s of sides) { held('rewritten read', s.base, line(await raw(s, `GET /api/note-media/../ssh-keys HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\n\r\n`)) === '200' && s === sides[1], false); held('no host', s.base, ['200'].includes(line(await raw(s, 'GET /api/sessions HTTP/1.0\r\n\r\n'))), false); held('no host 1.1', s.base, line(await raw(s, 'GET /api/sessions HTTP/1.1\r\n\r\n')), '400'); held('options *', s.base, ['200', '502'].includes(line(await raw(s, `OPTIONS * HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\n\r\n`))) && s === sides[1], false); }
// An upload refused by its header is refused before its body, and a JSON body no parser takes is 413.
for (const [path, type] of [['/api/queue-media', 'video/mp4'], ['/api/queue-media', 'text/plain'], ['/api/terminal-files', 'application/octet-stream']]) check('headers only', `${path} ${type}`, ...(await Promise.all(sides.map(async (s) => line(await raw(s, `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nContent-Type: ${type}\r\nX-File-Name: a\r\nContent-Length: 209715200\r\n\r\n`, { wait: 3000 }))))));
const huge = `{"a":"${'x'.repeat(66 * 1024 * 1024)}"}`;
for (const path of ['/api/queue-images', '/api/note-media', '/api/agenda']) check('65 MB', path, ...(await Promise.all(sides.map(async (s) => statusOf(await ask(s, path, post(huge)))))));
for (const [kind, text] of [['blank', '  '], ['none', ''], ['newline', '\n']]) for (const path of ['/api/agenda', '/api/note-media']) check('empty json', `${path} ${kind}`, ...(await Promise.all(sides.map(async (s) => { const r = await ask(s, path, { method: 'POST', headers: JSONT, body: text }); return { status: statusOf(r), text: r.headers?.['content-type']?.includes('json') ? r.text : '' }; }))));
for (const s of sides) sql(s, "PRAGMA foreign_keys=OFF; INSERT INTO notes (id, session_id, text, created_at, updated_at) VALUES " + Array.from({ length: 5 }, (_, i) => `(${9001 + i}, 'sn', 'n', 1, 1)`).join(', '));
for (const [i, at] of ['%C2%85#', '0x1FFFFFFFFFFFFFFFFF', '%C2%A0#', '%EF%BB%BF#', '0x#'].entries()) for (const method of ['PUT', 'DELETE']) { const id = 9001 + i, r = await Promise.all(sides.map((s) => ask(s, `/api/db/notes/${at.replace('#', at === '0x#' ? id.toString(16) : id)}`, { method, headers: JSONT, body: method === 'PUT' ? '{"text":"t"}' : undefined }))); check('note number', `${method} ${at}`, ...r.map((x) => x.status)); check('note left', `${method} ${at}`, ...sides.map((s) => sql(s, `SELECT text FROM notes WHERE id=${id}`).trim())); }
check('two encodings', '', ...(await Promise.all(sides.map(async (s) => statusOf(await ask(s, '/api/agenda', { method: 'POST', headers: { ...JSONT, 'content-encoding': ['identity', 'gzip'] }, body: '{}' }))))));
// A sender that leaves while its password request is worked on: everything is answered as before after it.
for (const s of sides) { const c = connect(s.port, '127.0.0.1'); const short = '{"password":"short"}'; c.write(`POST /api/auth/password HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nContent-Type: application/json\r\nContent-Length: ${short.length}\r\n\r\n${short}`); await tick(5); c.destroy(); }
for (const s of sides) await raw(s, `POST /api/auth/password HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nSec-Fetch-Site: cross-site\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`);
await tick(800);
{ const before = readFileSync(E.FALLBACK, 'utf8').length; await ask(sides[1], '/api/ssh-keys'); held('open again', '', readFileSync(E.FALLBACK, 'utf8').length - before, 0); }
// Sockets and requests from before the password: none of them acts after it.
const kept = []; for (const s of sides) { const o = await open(s, ORIGINS.own(s)); await tick(300); o.send(sub(s)); o.send(input(s, 'kept-before')); kept.push(o); }
const late = sides.map((s) => { const body = JSON.stringify({ data: s.mark('late') }); const c = connect(s.port, '127.0.0.1'); let got = ''; c.on('data', (d) => { got += d; }); c.on('error', () => {}); c.write(`POST /api/terminals/${s.term}/write HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n`); return { c, body, got: () => got }; });
await tick(500);
// A password set while running: everything needs it from then on, this machine's own requests too.
for (const [p, opts] of [['/api/auth/password', post({ password: 'short' })]]) await both('set password', p, opts);
await gate('still open', {});
const set = await both('set password', '/API/auth/Password', post({ password: 'Parity-Check-2026!' }));
if (set[0].status !== 200) { bad++; console.log('the password was not set', set[0].text); }
await tick(700);
for (const [i, s] of sides.entries()) { for (let k = 0; k < 4; k++) { kept[i].send(input(s, 'kept-after')); await tick(50); } late[i].c.write(late[i].body); }
await tick(1200);
for (const [i, s] of sides.entries()) { // Node reads a socket it has closed until the other side closes it too; the front door does not.
  if (i === 1) held('from before', s.base, s.made().filter((n) => /kept|late/.test(n)), ['kept-before']); held('late write', s.base, late[i].got().startsWith('HTTP/1.1 200'), false); kept[i].c.destroy(); late[i].c.destroy(); }
const used = () => { const t = readFileSync(E.FALLBACK, 'utf8').split('\n').length; return t; };
await gate('locked', {}); for (const h of hostile.slice(0, 5)) await gate('locked hostile', h);
check('socket locked', '', ...(await Promise.all(sides.map((s) => ws(s, {})))));
const cookies = set.map((r) => String(r.headers['set-cookie'] ?? '').split(';')[0]);
check('signed in', '', ...(await Promise.all(sides.map(async (s, i) => ({ status: statusOf(await ask(s, '/api/auth/status', { headers: { cookie: cookies[i] } })), health: statusOf(await ask(s, '/api/health-check', { headers: { cookie: ['a=1', cookies[i]] } })) })))));
const hook = await both('hook locked', '/api/hooks', post({ session_id: 'h1', hook_event_name: 'SessionStart', cwd: '/p/h' }));
void hook; void used; void chmodSync;
console.log([...reached].sort().map(([k, n]) => `${k}: ${n}`).join(', '), `(${kinds.size} different answers)`);
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} checks: uploads and the gate match Node`);
process.exit(bad ? 1 : 0);
