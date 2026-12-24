// The project-file routes, live: each request goes to Node ($NODE) over one folder tree and to the front
// door ($RUST, switched) over its twin; status, headers and body must be the same, and so must the trees
// and what was opened afterwards. Run through files-live.sh.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync, chmodSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
const { NODE, RUST, WORK } = process.env;
const N = Number(process.argv[2] ?? 1500);
let seed = Number(process.argv[3] ?? 7);
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (n) => Math.floor(rnd() * n), pick = (a) => a[int(a.length)], chance = (p) => rnd() < p;
const sides = [{ base: NODE, root: join(WORK, 'n/proj'), log: join(WORK, 'n.open') }, { base: RUST, root: join(WORK, 'r/proj'), log: join(WORK, 'r.open') }];
const grow = (root) => {
  rmSync(join(root, '..'), { recursive: true, force: true });
  for (const d of ['src/deep/er', 'node_modules/x', '.git', '.hidden', 'dist', 'a b', '中文', 'empty', 'locked', 'Src2']) mkdirSync(join(root, d), { recursive: true });
  const put = (f, data) => writeFileSync(join(root, f), data);
  put('README.md', '# Hi\n\ud800 needle é 中文 😀\r\n\u2028 "quoted" \\ \u0007\n'); put('src/index.ts', 'const needle = 1;\n'.repeat(9)); put('src/Index2.TSX', 'x'); put('src/deep/er/z.js', 'needle: 2: three\n');
  put('bom.txt', Buffer.from([0xef, 0xbb, 0xbf, 0x61])); put('bad.txt', Buffer.from([0x61, 0xff, 0xe4, 0xb8, 0x62, 0xf0, 0x9f, 0x98, 0x0a, 0xc0, 0x80, 0xed, 0xa0, 0x80])); put('empty.md', ''); put('nul.txt', 'a\0b');
  put('pic.png', Buffer.alloc(3000, 7)); put('song.mp3', Buffer.from(Array.from({ length: 300000 }, (_, i) => i % 251))); put('v.mp4', Buffer.alloc(70000, 1)); put('doc.PDF', '%PDF'); put('x.svg', '<svg onload="x"/>'); put('empty.mp4', '');
  put('a b/c d.md', 'needle'); put('中文/报告.md', 'needle 中'); put("it's (1)*!.bin", 'bin'); put('Makefile', 'all:'); put('noext', 'plain'); put('.env', 'A=1'); put('.env.local', 'B=2'); put('lib.exe', 'MZ'); put('node_modules/x/i.js', 'needle'); put('.git/c', 'needle'); put('dist/o.js', 'needle'); put('secret.md', 'no'); put('locked/in.md', 'in'); put('long.txt', `needle ${'y'.repeat(400)}\n${'needle\n'.repeat(700)}`); put('package-lock.json', 'needle');
  for (let i = 0; i < 130; i++) put(`Src2/f${i}.ts`, 'needle\n'.repeat(6));
  put('big.txt', ''); truncateSync(join(root, 'big.txt'), 10 * 1024 * 1024 + 1); put('big.pdf', ''); truncateSync(join(root, 'big.pdf'), 100 * 1024 * 1024 + 1); put('big.zip', ''); truncateSync(join(root, 'big.zip'), 100 * 1024 * 1024 + 1); put('big.mov', ''); truncateSync(join(root, 'big.mov'), 100 * 1024 * 1024 + 1);
  put('../outside.md', 'outside needle'); symlinkSync('../../outside.md', join(root, 'src/out.md')); symlinkSync('src', join(root, 'dirlink')); symlinkSync('gone', join(root, 'dangling')); symlinkSync('loop', join(root, 'loop'));
  let t = 1_700_000_000.0005; const age = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) age(p); if (!e.isSymbolicLink()) utimesSync(p, t, t), (t += 0.1237); } }; age(root); utimesSync(join(root, '../outside.md'), t, t);
  chmodSync(join(root, 'secret.md'), 0); chmodSync(join(root, 'locked'), 0);
};
const unlock = (root) => { for (const [f, m] of [['secret.md', 0o600], ['locked', 0o700]]) if (existsSync(join(root, f))) chmodSync(join(root, f), m); };
for (const s of sides) { if (existsSync(s.root)) unlock(s.root); grow(s.root); }
const ask = (side, method, path, { headers = {}, body } = {}) => new Promise((done, fail) => {
  const req = request(`${side.base}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) } }, (res) => { const h = createHash('sha1'); let n = 0; const parts = []; res.on('data', (c) => { h.update(c); n += c.length; if (n < 2e6) parts.push(c); }); res.on('end', () => done({ status: res.statusCode, headers: res.headers, n, sha: h.digest('hex'), text: n < 2e6 ? Buffer.concat(parts).toString() : '' })); res.on('error', fail); });
  req.on('error', fail); req.setTimeout(60000, () => req.destroy(new Error('timeout'))); req.end(body);
});
const DROP = new Set(['date', 'connection', 'keep-alive', 'transfer-encoding', 'etag', 'content-length', 'x-powered-by', 'vary']);
const view = (side, r, whole) => {
  const same = side.root.length === sides[0].root.length;
  if (!same) throw new Error('roots differ in length');
  const headers = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !DROP.has(k)).sort());
  let text = r.text.replaceAll(side.root, '<root>').replaceAll(join(side.root, '..'), '<up>');
  if (r.text && text !== r.text) return { status: r.status, headers, text };
  return { status: r.status, headers, n: r.n, sha: r.sha, text: whole ? text : text.slice(0, 400) };
};
const show = (a, b) => JSON.stringify({ ...a, headers: Object.fromEntries(Object.entries(a.headers ?? {}).filter(([k, v]) => b.headers?.[k] !== v)) }).slice(0, 700);
let bad = 0, checks = 0; const reached = new Map();
const both = async (label, method, path, opts = {}, norm = (v) => v) => {
  const q = (s) => [typeof path === 'function' ? path(s) : path, typeof opts === 'function' ? opts(s) : opts];
  const [a, b] = await Promise.all(sides.map(async (s) => { try { return norm(view(s, await ask(s, method, ...q(s)), label === 'grep' || label === 'remote')); } catch (e) { return norm({ error: String(e) }); } }));
  checks++; const k = `${label} ${a.status}`; reached.set(k, (reached.get(k) ?? 0) + 1);
  if (JSON.stringify(a) !== JSON.stringify(b) && bad++ < 15) console.log(`DIFFER ${label} ${q(sides[0])[0].slice(0, 200)} ${JSON.stringify(q(sides[0])[1]).slice(0, 200)}\n  node ${show(a, b)}\n  rust ${show(b, a)}`);
  return a;
};
const e = encodeURIComponent;
const FILES = ['README.md', 'src/index.ts', 'src/Index2.TSX', 'bom.txt', 'bad.txt', 'empty.md', 'nul.txt', 'pic.png', 'song.mp3', 'v.mp4', 'doc.PDF', 'x.svg', 'empty.mp4', 'a b/c d.md', '中文/报告.md', "it's (1)*!.bin", 'Makefile', 'noext', '.env', '.env.local', 'lib.exe', 'secret.md', 'locked/in.md', 'big.txt', 'big.pdf', 'src/out.md', 'dirlink/index.ts', 'dangling', 'loop', 'gone.md', 'README.md/x', 'dirlink', 'src', '', '/', 'locked', 'dist', 'empty', '.hidden', '中文', 'a b', 'node_modules', '../outside.md', '../proj/README.md', '../proj2/x', 'src/../README.md', '//README.md', './/src//', '..', '.', 'a\0b', 'x'.repeat(1024), 'x'.repeat(1025), 'é'.repeat(1024), 'y/'.repeat(300)];
const rootOf = (s) => { const k = rnd(); return k < 0.9 ? s : pick([`${s}/`, `${s}/.`, `${s}/src/..`, `${s}/gone`, '', '/', '/etc', '/tmp', 'relative/x', '~/x', `//${s.slice(1)}`]); };
const rooted = () => { const v = rootOf('\0'); return (s) => v.replaceAll('\0', s.root); };
const RANGES = ['bytes=0-', 'bytes=0-99', 'bytes=100-', 'bytes=-10', 'bytes=-0', 'bytes=5-2', 'bytes=999999999-', 'bytes=0-999999999', 'bytes=0-1,3-4', 'items=0-1', 'bytes=x-', 'bytes=', ' bytes=1-2 ', 'bytes=299999-', 'bytes=300000-', 'bytes=65535-65537'];
const reads = {
  list: () => { const r = rooted(), p = pick(FILES), h = pick(['', '', '&showHidden=true', '&showHidden=1', '&showHidden=false&showHidden=true']); const noPath = chance(0.1); return both('list', 'GET', (s) => `/api/files/list?root=${e(r(s))}${noPath ? '' : `&path=${e(p)}`}${h}`); },
  read: () => { const r = rooted(), p = pick(FILES); return both('read', 'GET', (s) => `/api/files/read?root=${e(r(s))}&path=${e(p)}`); },
  stream: () => { const r = rooted(), p = pick([...FILES, ...['song.mp3', 'v.mp4', 'pic.png', 'empty.mp4', 'x.svg']]), d = pick(['', '', '&download=1', '&download=0']); const big = p === 'big.pdf' && d === '&download=1'; return both('stream', big ? 'HEAD' : 'GET', (s) => `/api/files/stream?root=${e(r(s))}&path=${e(p)}${d}`, { headers: chance(0.5) ? { range: pick(RANGES) } : {} }, noSecret(p)); },
  resolve: () => { const tail = pick(FILES), how = int(8); return both('resolve', 'GET', (s) => `/api/files/resolve?path=${e([`${s.root}/${tail}`, `${s.root}/${tail}`, ` ${s.root}/${tail}\u00a0`, '~', '~/gone', '~x', tail, '/etc'][how])}`, {}, (v) => ({ status: v.status, headers: v.headers, text: v.text?.replace(/\/private[^"\\]*\/(home|fdhome)/g, '<home>') })); },
  grep: () => { const r = rooted(), q = pick(['needle', 'needle', 'needle: ', '中', 'const \\w+', 'x'.repeat(500), 'x'.repeat(501), '-v', '[', '', '  ', 'zzzqqq', 'A=1', '😀'.repeat(250)]), g = pick(['', '', '*.md', '!*.ts', ' src/** ', '[', 'a\0b']); return both('grep', 'GET', (s) => `/api/files/grep?root=${e(r(s))}&q=${e(q)}${g ? `&glob=${e(g)}` : ''}`, {}, grepped); },
};
// Node promises the length of a file it then cannot open, and drops the connection; Rust answers 500.
const noSecret = (p) => (v) => (/secret|locked\/in/.test(p) && [200, 206, 416, 500, undefined].includes(v.status) ? { text: 'unreadable' } : v);
// `rg` walks in no fixed order: the matches are compared as a set, and only counted past the cap.
const grepped = (v) => { try { const b = JSON.parse(v.text); return { status: v.status, headers: v.headers, count: b.matches?.length, truncated: b.truncated, matches: b.truncated ? 0 : b.matches?.map((m) => JSON.stringify(m)).sort(), error: b.error }; } catch { return { status: v.status, n: v.n }; } };
const CONTENT = ['', 'hello', 'é中😀', '\ud800x', 'a\0b', 'x'.repeat(5000), 'AAAA', 'aGk=', 'a G\nk', '_-8', 'aŁ', 7, null, undefined];
const WPATHS = ['new.md', 'sub/new.md', 'deep/a/b/c.txt', '/lead.md', 'README.md', 'src', 'secret.md', 'dirlink/via.md', 'dangling', 'README.md/x', '../escape.md', '', '/', 'x'.repeat(1025), 'a\0b', '中/新.md', 'n'.repeat(300), '\ud800.md', 'locked/n.md', 5];
const JSONH = { 'content-type': 'application/json' };
const post = (label, path, make, headers = JSONH, norm) => both(label, 'POST', path, (s) => ({ headers, body: typeof make === 'string' ? make : JSON.stringify(make(s)) }), norm);
const writes = {
  write: () => { const r = rooted(), [p, content, encoding] = [pick(WPATHS), pick(CONTENT), pick([undefined, undefined, 'utf8', 'base64', 'base64', 'hex', null])]; return post('write', '/api/files/write', (s) => ({ root: r(s), path: p, content, encoding })); },
  mkdir: () => { const r = rooted(), p = pick([...WPATHS, 'made', 'made/in', 'dirlink/made']); return post('mkdir', '/api/files/mkdir', (s) => ({ root: r(s), path: p })); },
  delete: () => { const r = rooted(), p = pick(['new.md', 'sub', 'deep', 'made', 'dirlink', 'dangling', 'loop', 'src/out.md', 'README.md', '', '/', '.', '/.', './', '..', 'src/..', '//', 'gone', 'empty', 'a b', 'locked/n.md', 'x', 'Src2/f1.ts', 'dirlink/deep', 'x'.repeat(1025)]); const n = int(130); const path = p === 'Src2/f1.ts' ? `Src2/f${n}.ts` : p; return post('delete', '/api/files/delete', (s) => ({ root: r(s), path })); },
  invalidate: () => post('invalidate', '/api/files/search/invalidate', pick([(s) => ({ root: s.root }), () => ({}), () => [], '{', '"x"'])),
  odd: () => { const op = pick(['write', 'mkdir', 'delete', 'reveal', 'open-external']); const [h, b] = pick([[JSONH, '{'], [JSONH, '[]'], [JSONH, '7'], [{ 'content-type': 'text/plain' }, '{"root":"/a/b","path":"xx"}'], [{}, '{}'], [JSONH, ''], [{ 'content-type': 'application/json; charset=utf-8' }, '{"root":"/a/b","path":7}'], [JSONH, '{"root":7,"path":"xx"}'], [{ ...JSONH, 'x-forwarded-for': '1.2.3.4' }, '{}'], [{ ...JSONH, origin: 'https://evil.test' }, '{"root":"/a/b","path":"xx"}']]); return post(`odd ${op}`, `/api/files/${op}`, b, h); },
  reveal: () => { const op = pick(['reveal', 'open-external']), r = rooted(), p = pick([...FILES.slice(0, 40), undefined, null, '', 7]); return post(op, `/api/files/${op}`, (s) => ({ root: r(s), path: p })); },
};
for (const op of Object.keys(reads)) for (let i = 0; i < N / 5; i++) await reads[op]();
// Search: the first answer for a root says it is indexing; asked again until it is ready. At most 20 a second.
const search = (s, q) => `/api/files/search?root=${e(s.root)}&q=${e(q)}`;
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
for (const s of sides) for (let i = 0; i < 50; i++) { const r = JSON.parse((await ask(s, 'GET', search(s, 'x'))).text); if (!r.indexing) break; await tick(100); }
for (const q of ['', ' ', 'index', 'needle', 'f1', 'src/', 'INDEX', '中', 'é', 'zz', 'md', 'f12.ts', 'i n', 'a b', 'dirlink', '.env', 'srcf']) { await tick(60); await both('search', 'GET', (s) => search(s, q)); }
for (const r of ['', '/', '/etc', 'x/y']) await both('search', 'GET', `/api/files/search?root=${e(r)}&q=a`);
for (const s of sides) writeFileSync(join(s.root, 'src/brand-new-file.ts'), 'x');
for (const s of sides) for (let i = 0; i < 60; i++) { const r = JSON.parse((await ask(s, 'GET', search(s, 'brand-new-file'))).text); if (r.results.length) break; await tick(150); if (i === 59) { bad++; console.log(`DIFFER ${s.base} never saw the new file`); } }
await both('search new', 'GET', (s) => search(s, 'brand-new'));
await post('invalidate', '/api/files/search/invalidate', (s) => ({ root: s.root }));
await both('search cold', 'GET', (s) => search(s, 'brand-new'));
await tick(1200);
const flood = await Promise.all(sides.map(async (s) => { const out = []; for (let i = 0; i < 30; i++) out.push((await ask(s, 'GET', `/api/files/search?root=&q=a`)).status); return out.join(','); }));
checks++; if (flood[0] !== flood[1]) { bad++; console.log(`DIFFER search flood\n  node ${flood[0]}\n  rust ${flood[1]}`); }
const tree = (dir) => Object.fromEntries(readdirSync(dir, { withFileTypes: true }).map((d) => { const p = join(dir, d.name), m = (lstatSync(p).mode & 0o777).toString(8); return [d.name, d.isSymbolicLink() ? `-> ${readlinkSync(p)}` : d.isDirectory() ? [m, tree(p)] : `${m} ${lstatSync(p).size > 2e6 ? lstatSync(p).size : createHash('sha1').update(readFileSync(p)).digest('hex')}`]; }));
// Writes that must land, each checked on both disks.
const KINDS = [undefined, 'utf8', 'base64', 'hex', null, 7];
for (const [i, encoding] of KINDS.entries()) for (const [k, content] of ['aGk=', 'a G\nk', '_-8', 'é中😀', '\ud800x', '', 'aŁ=b'].entries()) await post('write each', '/api/files/write', (s) => ({ root: s.root, path: `made/${i}/${k}/f.md`, content, encoding }));
for (const path of ['x\ud800.md', '/lead/in.md', 'made//two.md', './made/./dot.md', 'dirlink/via.md', 'README.md/x', 'src']) await post('write each', '/api/files/write', (s) => ({ root: s.root, path, content: 'w' }));
for (const path of ['', undefined, null, 'README.md', 'x\ud800.md', 'gone']) for (const op of ['reveal', 'open-external']) await post('open each', `/api/files/${op}`, (s) => ({ root: s.root, path }));
for (const s of sides) { symlinkSync('../src', join(s.root, 'made/l')); symlinkSync('nowhere', join(s.root, 'made/d')); }
for (const path of ['made/l', 'made/d', 'made/0/0/f.md', 'made/1']) await post('delete each', '/api/files/delete', (s) => ({ root: s.root, path }));
{ sides.forEach((s) => unlock(s.root)); const [a, b] = sides.map((s) => JSON.stringify(tree(s.root))); checks++; if (a !== b) { bad++; let i = 0; while (a[i] === b[i]) i++; console.log(`DIFFER the trees after each\n  node …${a.slice(i - 80, i + 120)}\n  rust …${b.slice(i - 80, i + 120)}`); } }
for (let i = 0; i < N; i++) {
  const op = pick(Object.keys(writes)); await writes[op]();
  if (i % 100 === 99 || i === N - 1) { await tick(50); sides.forEach((s) => unlock(s.root)); const [a, b] = sides.map((s) => JSON.stringify(tree(s.root))); checks++; if (a !== b) { bad++; console.log(`DIFFER the trees after ${i + 1} changes`); const at = [...a].findIndex((c, j) => c !== b[j]); console.log(`  node …${a.slice(Math.max(0, at - 150), at + 150)}\n  rust …${b.slice(Math.max(0, at - 150), at + 150)}`); break; } for (const s of sides) { if (existsSync(join(s.root, 'secret.md'))) chmodSync(join(s.root, 'secret.md'), 0); if (existsSync(join(s.root, 'locked'))) chmodSync(join(s.root, 'locked'), 0); } }
}
await tick(1100);
// Not plainly this computer: Node's gates decide for both, and nothing is read, written or opened.
for (const headers of [{ 'x-forwarded-for': '1.2.3.4' }, { host: 'evil.example' }, { origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }, { authorization: 'Bearer x' }]) {
  for (const path of ['list', 'read', 'stream', 'resolve', 'grep', 'search']) await both('remote', 'GET', (s) => `/api/files/${path}?root=${e(s.root)}&path=${path === 'resolve' ? e(join(s.root, 'README.md')) : 'README.md'}&q=needle&pattern=needle`, { headers }, path === 'grep' ? grepped : undefined);
  for (const path of ['write', 'mkdir', 'delete', 'reveal', 'open-external', 'search/invalidate']) await post('remote', `/api/files/${path}`, (s) => ({ root: s.root, path: 'README.md', content: 'x' }), { ...JSONH, ...headers });
}
await tick(1500);
const opened = sides.map((s) => (existsSync(s.log) ? readFileSync(s.log, 'utf8').replaceAll(s.root, '<root>').split('\n').sort().join('\n') : ''));
checks++; if (opened[0] !== opened[1]) { bad++; console.log(`DIFFER opened\n  node ${opened[0].slice(0, 500)}\n  rust ${opened[1].slice(0, 500)}`); }
sides.forEach((s) => unlock(s.root));
console.log([...reached].sort().map(([k, v]) => `${k}: ${v}`).join(', '));
console.log(`opened ${opened[0].split('\n').length - 1}`);
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} checks: file routes match Node`);
process.exit(bad ? 1 : 0);
