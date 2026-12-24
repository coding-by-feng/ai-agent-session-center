// What a phone sees: Node's phoneChatFilter.ts and filterPhoneKnownProjects against server/src/phone_filters.rs, on
// random answers shaped like the chat, transcript, subagent transcript and changes routes' (secret, secretInput,
// callUnknown, editPaths, inputTruncated in every combination, wrong types, missing parts) and random known-project
// lists over a made-up home (private folders, links, outside paths, the home itself).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

const [bin, cases, seed, root, scratch] = process.argv.slice(2);
const C = await import(`${root}/server/mobile/phoneChatFilter.ts`);
const P = await import(`${root}/server/mobile/phoneProfile.ts`);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const maybe = (p = 2) => rnd(p) === 0;

const base = mkdtempSync(join(scratch, 'pf-'));
const home = join(base, 'home');
for (const d of ['code/app', 'code/app/sub', 'Library/x', '.ssh/k', 'docs', 'proj.pem', 'a b']) mkdirSync(join(home, d), { recursive: true });
symlinkSync(join(home, '.ssh'), join(home, 'ssh-link'));
symlinkSync(join(home, 'code'), join(home, 'code-link'));
symlinkSync(base, join(home, 'up-link'));

const odd = (): unknown => pick([null, 1, 'x', true, [], {}]);
const paths = ['/a/b.ts', '/a/.env', '/h/.ssh/id_rsa', 'x/key.pem', 'notes.md', 'C:\\x\\id_ed25519', '/d/data.sqlite-wal', '/a/.git/config'];
function toolEntry(kindKey: 'kind' | 'role'): unknown {
  if (maybe(12)) return odd();
  if (kindKey === 'kind' && maybe(4)) return { kind: 'tool_use', input: pick([{ file_path: pick(paths), content: 'x' }, { notebook_path: pick(paths) }, { path: 1 }]), inputTruncated: maybe(), secret: true, secretInput: maybe(3) ? 1 : true };
  const e: Record<string, unknown> = {};
  const keys = ['id', kindKey, 'name', 'input', 'inputTruncated', 'output', 'truncated', 'secret', 'secretInput', 'callUnknown', 'editPaths'];
  for (const k of keys) {
    if (!maybe(3) && k !== kindKey) continue;
    if (k === kindKey) e[k] = pick(['tool_use', 'tool_result', 'text', 'thinking', 'user', 1]);
    else if (k === 'input') e[k] = kindKey === 'role' ? pick(['{"a":1}', '', 5]) : pick([{ file_path: pick(paths) }, { path: pick(paths), x: 1 }, { notebook_path: 3, path: pick(paths) }, { command: 'cat ~/.ssh/id_rsa' }, 'str', null, [1]]);
    else if (['secret', 'secretInput', 'callUnknown', 'truncated', 'inputTruncated'].includes(k)) e[k] = pick([true, true, false, 'true', 1]);
    else if (k === 'editPaths') e[k] = pick([[pick(paths)], [], 'x', null]);
    else e[k] = pick(['abc', 7, null]);
  }
  return e;
}
function body(which: string): unknown {
  if (maybe(15)) return odd();
  const entries = Array.from({ length: rnd(6) }, () => toolEntry(which === 'chat' ? 'kind' : 'role'));
  if (which === 'transcript') return maybe(10) ? { success: true, data: { entries } } : { success: true, data: maybe(10) ? 'x' : entries, more: 1 };
  if (which === 'changes') {
    if (maybe(2)) return { success: true, data: { files: maybe(8) ? 'x' : Array.from({ length: rnd(5) }, () => (maybe(8) ? odd() : { path: maybe(8) ? 4 : pick(paths), added: 1 })), total: 2 } };
    return { success: true, data: maybe(8) ? null : { path: maybe(8) ? 1 : pick(paths), hunks: [{ a: 1 }], redacted: maybe(3) ? false : undefined } };
  }
  if (which === 'known') {
    const options = [join(home, 'code'), join(home, 'code/app'), home, join(home, 'Library/x'), join(home, '.ssh/k'), join(home, 'ssh-link/k'), join(home, 'code-link/app'), join(home, 'up-link'), join(home, 'missing'), '/etc', join(home, 'proj.pem'), join(home, 'a b'), 'code', 7, null, `${home}/docs/../code`, `${home}/`];
    return maybe(10) ? { paths: 'x' } : { other: 1, paths: Array.from({ length: rnd(6) }, () => pick(options)) };
  }
  return { success: true, data: maybe(10) ? [] : { entries: maybe(10) ? 'x' : entries, cursor: 'c' } };
}

const lines: unknown[][] = [];
const expect: string[] = [];
const seen: Record<string, number> = {};
for (let i = 0; i < Number(cases); i++) {
  const which = pick(['chat', 'transcript', 'subagent', 'changes', 'known']);
  const b = JSON.parse(JSON.stringify(body(which)) ?? 'null');
  lines.push([which, b, home]);
  const out = which === 'chat' ? C.filterPhoneChatAnswer(b) : which === 'transcript' ? C.filterPhoneTranscriptAnswer(b)
    : which === 'subagent' ? C.filterPhoneSubagentTranscriptAnswer(b) : which === 'changes' ? C.filterPhoneChangesAnswer(b) : P.filterPhoneKnownProjects(b, home);
  const e = JSON.stringify(out);
  expect.push(e);
  if (e !== JSON.stringify(b)) seen[`${which} changed`] = (seen[`${which} changed`] ?? 0) + 1;
  if (/Hidden on phones/.test(e)) seen.hidden = (seen.hidden ?? 0) + 1;
  if (/"redacted":true,"note"/.test(e) || /redacted\\":true,\\"note/.test(e)) seen.note = (seen.note ?? 0) + 1;
  if (/"redacted":true,"paths"/.test(e) || /redacted\\":true,\\"paths/.test(e)) seen.paths = (seen.paths ?? 0) + 1;
  if (which === 'chat' && /_path":"[^"]*","redacted":true|"path":"[^"]*","redacted":true/.test(e)) seen.field = (seen.field ?? 0) + 1;
}
const run = spawnSync(bin, { input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
const got = run.stdout.split('\n').filter(Boolean);
let bad = 0;
for (const [i, l] of lines.entries()) {
  if (got[i] !== expect[i]) {
    bad++;
    if (bad <= 5) console.log(`DIFFER ${JSON.stringify(l).slice(0, 400)}\n node ${expect[i]?.slice(0, 400)}\n rust ${got[i]?.slice(0, 400)}`);
  }
}
console.log(bad ? `${bad} DIFFER` : `${lines.length} match`);
console.log(`reached: ${JSON.stringify(seen)}`);
process.exit(bad ? 1 : 0);
