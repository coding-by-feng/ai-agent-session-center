// The phone's folder picker: Node's listFolders (server/mobile/homeFolders.ts) against server/src/folders.rs on a
// made-up home in the scratch folder: hidden and secret folders, links inside and out of the home and in a loop,
// files, numbered and accented names for the sort, a folder past the 5000-entry scan limit; random requests
// (~, ~/x, absolute, relative, .., trailing slashes, blanks, missing folders, too long) and small limits.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [bin, cases, seed, root, scratch] = process.argv.slice(2);
const H = await import(`${root}/server/mobile/homeFolders.ts`);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];

const base = mkdtempSync(join(scratch, 'folders-'));
const home = join(base, 'home');
const outside = join(base, 'outside');
const dirs = ['code', 'code/app', 'code/app/src', 'code/a2', 'code/a10', 'code/A1', 'code/ä', 'code/Zebra', 'code/zeta', 'code/10 items', 'code/9 items',
  'code/.git', 'code/.hidden', 'code/keys.pem', 'code/id_rsa', 'code/credentials', 'code/data.sqlite', 'code/.env.local', 'code/library',
  'Library', 'Library/x', '.ssh', '.config', 'Documents', 'Documents/Notes', 'Documents/Notes/2026', 'emoji 😀', 'space name', 'big'];
for (const d of dirs) mkdirSync(join(home, d), { recursive: true });
mkdirSync(join(outside, 'secret'), { recursive: true });
writeFileSync(join(home, 'code', 'file.txt'), 'x');
writeFileSync(join(home, 'code', 'b-file'), 'x');
symlinkSync(join(home, 'Documents'), join(home, 'code', 'docs-link'));
symlinkSync(outside, join(home, 'code', 'out-link'));
symlinkSync(join(home, '.ssh'), join(home, 'code', 'ssh-link'));
symlinkSync(join(home, 'code', 'file.txt'), join(home, 'code', 'file-link'));
symlinkSync(join(home, 'code', 'gone'), join(home, 'code', 'dangling'));
symlinkSync(join(home, 'code', 'loop-b'), join(home, 'code', 'loop-a'));
symlinkSync(join(home, 'code', 'loop-a'), join(home, 'code', 'loop-b'));
symlinkSync(join(home, 'Library'), join(home, 'lib-link'));
symlinkSync(join(home, 'code'), join(home, 'code-link'));
for (let i = 0; i < 5003; i++) (i % 20 ? writeFileSync(join(home, 'big', `f${i}`), '') : mkdirSync(join(home, 'big', `d${i}`)));

const parts = ['code', 'app', 'src', 'Documents', 'Notes', '2026', 'Library', '.ssh', '.config', 'code-link', 'lib-link', 'docs-link', 'out-link', 'ssh-link', 'file-link', 'dangling', 'loop-a', 'missing', 'a10', 'ä', 'emoji 😀', 'space name', 'big', '..', '.', '', 'keys.pem', 'library'];
const request = (): string => {
  const tail = Array.from({ length: rnd(4) }, () => pick(parts)).join('/');
  const k = rnd(12);
  if (k === 0) return pick(['', ' ', '~', ' ~ ', '~/', '/', '..', 'code', '~x']);
  if (k === 1) return `${outside}/${tail}`;
  if (k === 2) return tail;
  if (k === 3) return `${home}//${tail}/`;
  if (k === 4) return '~/' + 'x'.repeat(1030);
  if (k <= 7) return `~/${tail}`;
  return `${home}/${tail}`;
};
const lines: unknown[][] = [];
const expect: unknown[] = [];
for (let i = 0; i < Number(cases); i++) {
  const req = request();
  const limit = rnd(3) === 0 ? pick([0, 1, 2, 3, 5]) : null;
  lines.push([req, home, limit]);
  expect.push(limit === null
    ? (req.length <= 1024 ? await H.listFolders(req, home) : null)
    : await H.listFolders(req, home, limit));
}
const run = spawnSync(bin, { input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
const got = run.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
let bad = 0;
const seen: Record<string, number> = {};
const count = (k: string) => { seen[k] = (seen[k] ?? 0) + 1; };
for (const [i, l] of lines.entries()) {
  const e = expect[i] as any;
  if (e === null) count('refused'); else { count('listed'); if (e.truncated) count('truncated'); if (e.folders.length > 2) count('3+ folders'); if (e.parent === null) count('at home'); if (e.path.endsWith('/code') && e.folders.length > 8) count('code, sorted'); if (e.path.endsWith('/big')) count(e.truncated && e.folders.length < 500 && l[2] === null ? 'big, scan cut' : 'big'); }
  if (JSON.stringify(got[i]) !== JSON.stringify(e)) {
    bad++;
    if (bad <= 6) console.log(`DIFFER ${JSON.stringify(l).slice(0, 200)}\n node ${JSON.stringify(e)?.slice(0, 500)}\n rust ${JSON.stringify(got[i])?.slice(0, 500)}`);
  }
}
console.log(bad ? `${bad} DIFFER` : `${lines.length} match`);
console.log(`reached: ${JSON.stringify(seen)}`);
process.exit(bad ? 1 : 0);
