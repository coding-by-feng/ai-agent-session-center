// Random screens, Codex configs and program names: Node's codexReadyWatch, codexTrust and isAgentProcessName
// against server/src/codex_ready.rs.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const [bin, cases, seed, root] = process.argv.slice(2);
const load = (p: string): Promise<any> => import(`${root}/${p}`);
const R = await load('server/codexReadyWatch.ts'), T = await load('server/codexTrust.ts'), P = await load('server/mobile/phoneProfile.ts');
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const some = (n: number, f: () => string): string => Array.from({ length: rnd(n) }, f).join('');
const versions = join(homedir(), '.local/share/claude/versions');
mkdirSync(versions, { recursive: true });
for (const v of ['2.1.301', '1.0.0-beta.1', '1.2.3.4', 'x']) writeFileSync(join(versions, v), '');
const screen = (): string => some(9, () => pick(['›', '›', ' ', '\n', '1.', '12.', '1', '.', 'a', 'Press Enter', 'press  enter', 'PRESS ENTER', '\x1b[1m', '\x1b[38;5;2m', '\x1b[?25l', '\x1b]0;t\x07', '\x1b]0;t\x1b\\', '\x1b(', '\x1bM', '\x1b7', '\x1b[', ' ', ' ', '\u0085', '﻿', '١.', 'é', '😀', '\x1b]x', 'ſ', 'K']));
const key = (): string => pick(['/p/a', '/p/é', '/p/a b', '/p/a/', '', '/p/"q"', '/p/😀', '/p/a.b']);
const config = (): string => some(6, () => pick<() => string>([
  () => `[projects.${JSON.stringify(key())}]\ntrust_level = ${pick(['"trusted"', "'trusted'", '"untrusted"', 'true', '"trusted "', '"""trusted"""'])}\n`,
  () => `[projects.'${pick(['/p/x', '/p/y'])}']\ntrust_level = "trusted"\nother = 1\n`, () => `model = "x"\n`, () => `[projects]\n`, () => `[a]\nb = [1, 2]\n`, () => `projects = ${pick(['1', '{ "/p/in" = { trust_level = "trusted" } }', '[]'])}\n`,
  () => `[[projects]]\nx = 1\n`, () => '# note\n', () => `bad line\n`, () => `[projects."/p/arr"]\ntrust_level = ["trusted"]\n`, () => `d = 2026-10-20T00:00:00Z\n`, () => `projects."/p/dot".trust_level = "trusted"\n`, () => `n = 0x1f\nf = 1e3\n`,
])());
const program = (): string => pick(['', '', '/bin/', '/', versions + '/', `${versions}/../versions/`, './', 'bin/']) + pick(['claude', 'Claude', 'codex', 'node', 'zsh', 'opencode', 'agy', 'gemini', 'claude ', 'codex\0', '2.1.301', '2.1.302', '1.0.0-beta.1', '1.2.3.4', 'x', '1.2', '', 'CODEX/', '2.1.301/', 'ſ', 'codex ', '1.0.0-', '1.0.0-_']);
const chunks = (): string[] => Array.from({ length: rnd(6) }, () => pick(['a', '😀', 'é', '\n']).repeat(rnd(5000)));
const inputs = Array.from({ length: Number(cases) }, (_, i) => [screen(), config(), program(), i % 50 === 0 ? chunks() : []] as const);
const run = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8', env: process.env });
if (run.status !== 0) console.log(run.stderr.slice(0, 600));
const lines = run.stdout.split('\n');
let bad = 0; const yes = [0, 0, 0];
inputs.forEach(([s, c, p, parts], i) => {
  // Node keeps UTF-16 units, so a cut can halve a pair; the half shows as U+FFFD and never matters to what is read.
  let seen = ''; for (const part of parts) seen = (seen + part).slice(-R.CODEX_READY_KEEP_CHARS);
  const want = [R.showsCodexInput(s), T.trustedFolders(c).sort(), P.isAgentProcessName(p), seen.replace(/^[\udc00-\udfff]/, '')];
  if (want[0]) yes[0]++; if (want[1].length) yes[1]++; if (want[2]) yes[2]++;
  if (JSON.stringify(want) !== lines[i] && bad++ < 6) console.log(`DIFFER ${JSON.stringify([s, c, p])}\n node ${JSON.stringify(want).slice(0, 400)}\n rust ${lines[i]?.slice(0, 400)}`);
});
console.log(bad ? `${bad} of ${inputs.length} DIFFER` : `${inputs.length} match (${yes.join(', ')})`);
process.exit(bad ? 1 : 0);
