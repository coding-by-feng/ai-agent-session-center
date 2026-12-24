// Random status-command output: Node's parseClaudeAuthStatus / parseCodexLoginStatus (server/cliAuth.ts) and its
// enabled-CLI reading (serverConfig.ts spread + index.ts filter) against server/src/cli_auth.rs.
import { spawnSync } from 'node:child_process';

const [bin, cases, seed, root] = process.argv.slice(2);
const A = await import(`${root}/server/cliAuth.ts`);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const SP = ['', ' ', '  ', '\t', ' ', '﻿', ' ', ' ', '\r', '\r\n', '\n', '　', '\u0085', '᠎', '​'];
const ESC = ['', '\x1b[2m', '\x1b[0m', '\x1b]0;t\x07', '\x1b(B', '\x1b=', '\x1b\x1b[1m[', '\x1b[?25l'];
const codexBits = ['Logged in using ChatGPT', 'Logged in using an API key - sk-***', 'logged IN USING a Team', 'Logged in using', 'Logged in using ',
  'Not logged in', 'not logged in.', 'Not logged inside', 'NOT LOGGED IN_x', 'Logged in using An  ', 'Logged in using api KEY', 'Logged in using ſso',
  'Logged in usinG\nChatGPT', 'Error: config', 'Ⅼogged in using x', 'Logged in using x', 'Logged in using a', 'Logged in using an'];
const claudeBits = ['{"loggedIn":true,"authMethod":"claude.ai"}', '{"loggedIn":false,"authMethod":"none"}', '{"loggedIn":true,"authMethod":"none"}',
  '{"loggedIn":true}', '{"loggedIn":"yes"}', '{"loggedIn":true,"authMethod":3}', '{"loggedIn":1}', 'null', '{ bad }', '[{"loggedIn":true}]',
  '{"loggedIn":true,"loggedIn":false}', 'error: unknown command', '}{', '{"a":{"loggedIn":true}}', '{"loggedIn":true,"authMethod":"console"}', 'Warning: x'];
const errs = ['', 'zsh: command not found: codex', 'sh: claude: COMMAND NOT FOUND', 'bash: line 1: x: command not foundx', 'oops', 'é'.repeat(250)];
const blob = (bits: string[]) => Array.from({ length: rnd(4) }, () => `${pick(ESC)}${pick(SP)}${pick(bits)}${pick(SP)}${pick(ESC)}`).join(pick(['\n', '\r\n', '', ' ', ' ']));
const run = (bits: string[]) => ({ code: pick([0, 1, 127, 2, null]), stdout: rnd(8) ? blob(bits) : 'x'.repeat(rnd(300)) + '😀'.repeat(rnd(120)), stderr: rnd(3) ? pick(errs) : blob(bits), timedOut: !rnd(15) });
const configs = [null, '', '{', 'null', '5', '"claude"', '[]', '{}', '{"enabledClis":["claude","codex"]}', '{"enabledClis":["codex"]}', '{"enabledClis":[]}',
  '{"enabledClis":null}', '{"enabledClis":"claudecodex"}', '{"enabledClis":"code"}', '{"enabledClis":3}', '{"enabledClis":{}}', '{"enabledClis":true}',
  '{"enabledClis":["Claude"," codex"]}', '{"enabledClis":[["claude"]]}', '{"port":1}', '{"enabledClis":["codex","claude","codex"]}'];
const DEFAULTS = { port: 3333, enabledClis: ['claude'] };
const enabledNode = (t: string | null) => {
  let user: unknown = {};
  try { if (t === null) throw new Error('no file'); user = JSON.parse(t); } catch { user = {}; }
  const config = { ...DEFAULTS, ...(user as object) } as { enabledClis: { includes(x: string): boolean } };
  try { return ['claude', 'codex'].filter((cli) => config.enabledClis.includes(cli)); } catch { return 'throws'; }
};
const inputs = Array.from({ length: Number(cases) }, () => {
  const k = pick(['claude', 'codex', 'enabled']);
  return [k, k === 'enabled' ? pick(configs) : run(k === 'claude' ? claudeBits : codexBits)] as [string, any];
});
const out = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
if (out.status !== 0) console.log(out.stderr.slice(0, 600));
const got = out.stdout.split('\n');
let bad = 0; const seen: Record<string, number> = {};
for (const [i, [k, a]] of inputs.entries()) {
  const want = k === 'enabled' ? enabledNode(a) : (k === 'claude' ? A.parseClaudeAuthStatus : A.parseCodexLoginStatus)(a.timedOut ? a : a) as any;
  const w = k === 'enabled' ? want : (a.timedOut ? { state: 'unknown', method: null, detail: 'timed out' } : want);
  const key = k === 'enabled' ? `enabled:${JSON.stringify(w)}` : `${k}:${(w as any).state}`; seen[key] = (seen[key] ?? 0) + 1;
  if (JSON.stringify(w) !== got[i] && bad++ < 4) console.log(`DIFFER ${k} ${JSON.stringify(a).slice(0, 400)}\n node ${JSON.stringify(w)}\n rust ${got[i]}`);
}
console.log(bad ? `${bad} of ${inputs.length} DIFFER` : `${inputs.length} match ${JSON.stringify(seen)}`);
process.exit(bad ? 1 : 0);
