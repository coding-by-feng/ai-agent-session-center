// Node's project-file helpers (server/apiRouter.ts, fileStreamPolicy.ts, fileIndexCache.ts) against
// liteplus-server's (examples/files_replay): paths, names, ranges, sorting, grep output, base64, the fuzzy
// index. The functions a module keeps to itself are cut out of its source. Run through offline-compare.sh.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { transformSync } from 'esbuild';
const [bin, countArg, seedArg, repo, dir] = process.argv.slice(2);
const N = Number(countArg ?? 20000);
let seed = Number(seedArg ?? 1);
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const int = (n: number) => Math.floor(rnd() * n);
const pick = <T,>(a: readonly T[]): T => a[int(a.length)];
const chance = (p: number) => rnd() < p;
const load = async (name: string, source: string) => {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, transformSync(source, { loader: 'ts', format: 'esm' }).code);
  return import(file);
};
const router = readFileSync(join(repo, 'server/apiRouter.ts'), 'utf8');
const cut = (from: string, to: string) => { const a = router.indexOf(from), b = router.indexOf(to, a); if (a < 0 || b < 0) throw new Error(`not in apiRouter.ts: ${from}`); return router.slice(a, b); };
const parse = cut("const output = stdout || '';", 'resolve({ matches, truncated });');
const R = await load('router', `import { extname, resolve, sep } from 'node:path';
${cut('const TEXT_EXTENSIONS', 'const filePathSchema')}
const mimeMap: Record<string, string> = ${cut("{\n      '.pdf': 'application/pdf'", '\n    const contentType')}
export const grep = (stdout: string) => { const MAX_RESULTS = 500; ${parse}; return { matches, truncated }; };
export { isTextFile, isAllowedProjectRoot, resolveProjectPath, STREAMABLE_EXTENSIONS, mimeMap };`);
const P = await load('policy', readFileSync(join(repo, 'server/fileStreamPolicy.ts'), 'utf8'));
const I = await load('index', readFileSync(join(repo, 'server/fileIndexCache.ts'), 'utf8').replace("import log from './logger.js';", 'const log = { debug() {}, error() {} };') + '\nexport { cache, building, buildIndex, SKIP_DIRS };');
const PARTS = ['a', 'B', 'src', '.', '..', '...', '', '~', 'é', '中文', 'a b', 'x.ts', '.git', 'Users', 'etc', 'usr', 'tmp', 'private', 'node_modules', '\0', 'C:\\', 'a\\b'];
const path = () => `${pick(['/', '/', '/', '', '//', './', '../'])}${Array.from({ length: int(5) }, () => pick(PARTS)).join('/')}${pick(['', '', '/', '//'])}`;
const EXTS = ['.md', '.TS', '.json', '.PDF', '.mp4', '.Mp3', '.svg', '.env', '.local', '.example', '.gitignore', '.exe', '.ﬀ', '.İ', '.', '', '.docx', '.xlsx', '.ogg', '.zip', '.lock', '.tsx', '.K'];
const NAMES = ['Dockerfile', 'Makefile', 'README', 'CLAUDE', 'a', '.', '..', '.env', 'x y', '报告', "it's(1)*!", 'é', 'file', '😀', 'a.b', '', 'Gemfile', '.gitignore', 'Procfile', 'Rakefile', 'LICENSE', 'dockerfile'];
const name = () => `${pick(NAMES)}${pick(EXTS)}${chance(0.1) ? pick(EXTS) : ''}`;
const SIZES = [10747904, 0, 1, 2, 100, 1023, 52429, 1048576, 10485760, 10485761, 104857600, 104857601, 140296602, 3000000000];
const num = () => pick(['', '', '0', '1', '2', '99', '100', '101', '007', '99999999999999999999', '104857600', '-1', 'x', '1.5', '٣']);
const range = () => chance(0.05) ? undefined : `${pick(['', '', '', ' ', '\t'])}${pick(['bytes=', 'bytes=', 'bytes=', 'bytes=', 'Bytes=', 'items=', 'bytes', ''])}${num()}${pick(['-', '-', '-', '--', '', '-5,7-'])}${num()}${pick(['', '', ' ', ', '])}`;
const WORDS = ['alpha', 'Alpha', 'ALPHA', 'beta', 'Béta', 'beta2', 'beta10', 'a_b', 'a-b', 'a.b', 'ab', 'a b', '_x', '.x', 'Z', 'z', 'é', 'e', 'É', '中', '文', 'ß', 'ss', 'İ', 'i', 'ı', 'ø', 'o', '1', '10', '2', '😀', 'ａ', '', 'α', 'Σ', 'σς', 'README.md', 'readme.md', 'index.ts', 'Index.tsx', 'co-op', 'coop', "don't", 'ﬁ', 'fi', 'ال', '\u0301e', 'e\u0301', '(a)', '[a]', '$a', '#a', '@a', '`', '~'];
const FILES = ['./a.ts', 'a:1:b.ts', './src/x.ts', './', 'x', 'C:\\a', '', './é.md', ':2:', '12', './a:b', './a:3'];
const grepLine = () => chance(0.12) ? pick(['', 'Binary file ./a matches', '--', './a.ts', ':', '1:2:3', '::', './a:1']) : `${pick(FILES)}${pick([':', ':', ':', '-', ''])}${pick(['1', '12', '0', '007', '99999999999999999999', 'x', '', '٣'])}${pick([':', ':', ':', '-', ''])}${pick(['', 'text', 'a:1:b', 'r\r', 'x\u2028y', '中'.repeat(200), '😀'.repeat(151), `x${'😀'.repeat(160)}`, 'z'.repeat(301), ' \t'])}`;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const base64 = () => {
  const body = Array.from({ length: int(12) }, () => B64[int(64)]).join('');
  const k = rnd();
  if (k < 0.3) return Buffer.from(body).toString('base64');
  if (k < 0.4) return Buffer.from(body).toString('base64url');
  if (k < 0.5) return Buffer.from(body).toString('base64').replace(/(.{3})/g, '$1\n');
  return Array.from({ length: int(14) }, () => chance(0.82) ? B64[int(64)] : pick(['=', '=', '==', ' ', '\n', '-', '_', '!', 'é', '中', 'Ł', '\0', '😀', '\u2028', '.'])).join('');
};
const SPACES = [' ', '\t', '\n', '\u00a0', '\ufeff', '\u2003', '\u3000', '\u180e', '\u200b', '\u0085', '\u001f', 'a', 'é', ''];
const SEG = ['src', 'lib', 'a', 'Auth', 'auth', 'index', 'README', 'b', 'utils', 'é', 'İx', 'ΣΑΣ', '中文', 'x-y', 'test'];
const entry = () => `${Array.from({ length: 1 + int(4) }, () => pick(SEG)).join('/')}${pick(['', '.ts', '.TSX', '.md', '/', '/'])}`;
const gens: Record<string, () => [unknown[], () => unknown]> = {
  path: () => { const [r, p] = [path(), path()]; const safe = chance(0.5) ? `/a/${pick(PARTS)}${pick(['', '', '/', '/..', '/.'])}` : r; return [[safe, p], () => { const abs = safe.startsWith('/') ? safe : `/${safe}`; return [R.isAllowedProjectRoot(safe) && safe.startsWith('/'), safe.startsWith('/') ? R.resolveProjectPath(safe, p) : 'skip', resolve('/', abs), dirname(resolve('/', abs))]; }]; },
  name: () => { const [n, size] = [`${pick(['', '', '/', 'a/', '/x.y/'])}${name()}`, pick(SIZES)]; const base = basename(n), ext = extname(n).toLowerCase(); return [[n, size], () => [base, ext, R.isTextFile(base), P.attachmentDisposition(n), R.STREAMABLE_EXTENSIONS.has(ext) ? R.mimeMap[ext] : null, P.refusesStreamSize(ext, size), (size / 1024 / 1024).toFixed(1)]]; },
  range: () => { const [h, size] = [range(), pick([0, 1, 2, 100, 101, 104857601])]; return [[h ?? null, size], () => { const r = P.parseByteRange(h, size); return r && typeof r === 'object' ? [r.start, r.end] : r; }]; },
  sort: () => { const all = Array.from({ length: 2 + int(8) }, () => chance(0.7) ? pick(WORDS) : pick(WORDS) + pick(WORDS)); return [all, () => [...all].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))]; },
  grep: () => { const out = chance(0.02) ? Array.from({ length: 498 + int(5) }, () => './a.ts:1:x').join('\n') : Array.from({ length: int(5) }, grepLine).join('\n') + pick(['', '\n']); return [[out], () => R.grep(out)]; },
  base64: () => { const t = base64(); return [[t], () => [...Buffer.from(t, 'base64')]]; },
  trim: () => { const t = Array.from({ length: int(6) }, () => pick(SPACES)).join(''); return [[t], () => t.trim()]; },
  search: () => {
    const entries = Array.from({ length: chance(0.05) ? 150 : int(60) }, entry);
    const q = chance(0.6) ? pick(SEG).slice(0, 1 + int(4)) : chance(0.5) ? pick(['s/', 'sx', 'ab', 'ath', '/', 'ix', 'σ', 'i̇', 'i', 'src/a', 'zzz', 'a.ts', 'lts']) : pick(entries.length ? entries : ['x']).slice(0, 8).replace(/\/$/, '') || 'a';
    return [[q, ...entries], () => {
      const list = entries.map((e) => { const p = e.replace(/\/+$/, ''), n = p.split('/').pop()!; return { path: p, name: n, pathLower: p.toLowerCase(), nameLower: n.toLowerCase(), type: e.endsWith('/') ? 'dir' : 'file' }; });
      I.cache.set('/r', { entries: list, builtAt: Date.now() });
      return [I.searchFiles('/r', q).results, I.listTopEntries('/r').results];
    }];
  },
};
let bad = 0;
const run = (cases: [string, unknown[], () => unknown][]) => {
  const out = execFileSync(bin, { input: cases.map(([op, args]) => JSON.stringify([op, ...args])).join('\n') + '\n', maxBuffer: 1 << 30 }).toString().split('\n');
  cases.forEach(([op, args, f], i) => {
    const want: any = f(), got = out[i] ? JSON.parse(out[i]) : undefined;
    if (op === 'path' && want[1] === 'skip') { want[1] = got?.[1]; want[0] = got?.[0] === false ? false : want[0]; }
    if (JSON.stringify(want) === JSON.stringify(got)) return;
    if (bad++ < 12) console.log(`DIFFER ${op} ${JSON.stringify(args).slice(0, 300)}\n  node ${JSON.stringify(want).slice(0, 300)}\n  rust ${JSON.stringify(got)?.slice(0, 300)}`);
  });
};
for (const op of Object.keys(gens)) {
  const before = bad, n = op === 'search' ? Math.ceil(N / 10) : N;
  for (let done = 0; done < n; done += 1000) run(Array.from({ length: Math.min(1000, n - done) }, () => { const [args, f] = gens[op](); return [op, args, f] as [string, unknown[], () => unknown]; }));
  console.log(`${op}: ${n - (bad - before)}/${n} match`);
}
// The index of a real folder: skipped and hidden folders, links, depth, order.
const top = join(dir, 'tree');
for (const d of ['src/b', 'src/B2', 'src/a', 'node_modules/x', '.git/o', '.hidden', 'dist', 'build2', 'é', Array.from({ length: 13 }, (_, i) => `d${i}`).join('/')]) mkdirSync(join(top, d), { recursive: true });
for (const f of ['z.txt', 'Z.md', 'a.ts', '.env', 'src/a/x.ts', 'src/b/_y', 'src/B2/q', 'node_modules/x/i.js', '.hidden/n', 'd0/d1/d2/d3/d4/d5/d6/d7/d8/d9/in.txt', 'd0/d1/d2/d3/d4/d5/d6/d7/d8/d9/d10/out.txt', 'é/中.md', 'build']) writeFileSync(join(top, f), '');
symlinkSync('src', join(top, 'link')); symlinkSync('gone', join(top, 'dangling'));
for (const [root, label] of [[top, 'tree'], [join(top, 'nothing'), 'missing'], [join(repo, 'src'), 'src'], [join(repo, 'server'), 'server']]) {
  const want = (await I.buildIndex(root)).map((e: any) => e.path + (e.type === 'dir' ? '/' : ''));
  const before = bad;
  run([['build', [root], () => want]]);
  console.log(`index of ${label} (${want.length}): ${bad === before ? 'match' : 'DIFFER'}`);
}
console.log(bad ? `${bad} DIFFER` : 'project files match Node');
process.exit(bad ? 1 : 0);
