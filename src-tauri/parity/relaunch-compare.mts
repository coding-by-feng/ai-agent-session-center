// Random cards: Node's buildResumeCommand, reconnectResumeLine + relaunchLineOf and resumableIdOf against
// server/src/relaunch.rs. A card Rust leaves to Node (another CLI, a central) is counted, not compared.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { appendSessionName, applyClaudeLaunchFlags, reconstructPermissionFlags, stripClaudeSessionName } from '../../server/config.js';
import { buildForkCommand, stripClaudeSessionFlags, buildResumeCommand, buildStartupLaunchCommand, reconnectResumeLine } from '../../server/apiRouter.js';
import { resumableIdOf } from '../../server/sessionStore.js';
import { relaunchLineOf } from '../../server/mcp/relaunchRule.js';

const [bin, cases = '20000', seed = '1'] = process.argv.slice(2);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(list: readonly T[]): T => list[rnd(list.length)];
const some = <T,>(p: number, f: () => T): T | undefined => (rnd(100) < p ? f() : undefined);
const IDS = ['11111111-2222-4333-8444-555555555555', 'ABCDEF01-2222-4333-8444-00000000000f', 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'];
const home = process.env.HOME as string;
for (const [dir, id] of [['-work-a', IDS[0]], ['work-b.c', IDS[0]], ['-work-b-c', IDS[1]]]) { mkdirSync(`${home}/.claude/projects/${dir}`, { recursive: true }); writeFileSync(`${home}/.claude/projects/${dir}/${id}.jsonl`, ''); }
mkdirSync(`${home}/t`, { recursive: true });
for (const f of ['x.jsonl', 'term-1.jsonl', '.jsonl', 'a b.jsonl', 'plain']) writeFileSync(`${home}/t/${f}`, '');
const TITLES = ['Alpha', 'a b', '', '  ', 'it\'s', 'q"uote', '$(id) `x`', 'bang!', 'back\\slash', 'line\nbreak', '-n x', '标题', 'x --model y', '\u00a0pad\u00a0'];
const value = (): string => pick(['Alpha', '"a b"', '"q\\"x"', "'it s'", 'two words', '"unclosed', '-x', '""', 'a\u00a0b', '--', '"b\\\\"']);
const word = (): string => pick([
  () => `-n ${value()}`, () => `--name=${value()}`, () => `--name  ${value()}`, () => `--resume ${pick(["'x'", pick(IDS), `'${pick(IDS)}'`, '--yolo', 'x-', ''])}`,
  () => '--continue', () => `--fork-session${pick(['', ' x', " 'y z'", ' --yolo'])}`, () => `--model${pick([' sonnet', '=opus', ' claude-opus-4-8[1m]', '', ' --x', '=', ' -', 'x'])}`,
  () => `--effort${pick([' high', '=low', '', ' --y', 's', ' -h'])}`, () => '--dangerously-skip-permissions', () => `--permission-mode ${pick(['plan', 'auto-edit'])}`,
  () => pick(IDS), () => `'${pick(IDS)}'`, () => `"${pick(IDS)}x"`, () => `${pick(IDS)}x`, () => `'${pick(IDS)}'x`, () => '"explain x"', () => '/init', () => '|| claude', () => '&& ls', () => '--continued', () => '--resumed x',
  () => `--settings '{"statusLine":{"type":"command","command":"~/.claude/hooks/dashboard-statusline.sh"}}'`, () => '$x', () => '—', () => "'",
])();
const command = (): string => {
  const head = pick(['claude', 'claude', 'claude', 'claude', '/usr/bin/claude', '/a/claude/bin/claude', 'CLAUDE', 'claude-x', 'FOO=1 claude', ' claude', 'env claude', 'zsh', 'codex', '/claude/codex', 'opencode', 'agy', 'claudes', '']);
  let line = head;
  for (let n = rnd(5); n > 0; n--) line += pick([' ', ' ', ' ', '  ', '\t', '\u00a0']) + word();
  return line + pick(['', '', ' ']);
};
const inputs: { card: Record<string, unknown>; id: string }[] = [];
for (let i = 0; i < Number(cases); i++) {
  const sessionId = pick([...IDS, 'term-1-abc', 'pty-9', `x${IDS[0]}y`, "it's", `${IDS[2]}'`]);
  const card: Record<string, unknown> = {
    sessionId, startupCommand: some(60, command), sshCommand: some(40, command), title: some(80, () => pick(TITLES)) ?? pick([null, undefined]),
    sshConfig: some(50, () => ({ host: pick(['localhost', '127.0.0.1', '', undefined, 'box']), username: some(70, () => 'me'), command: some(60, command) })),
    launchResumeId: some(30, () => pick([...IDS, ''])), permissionMode: some(50, () => pick(['default', 'plan', 'bypassPermissions', 'full_auto', 'auto edit', 'YOLO', '', null])),
    model: some(50, () => pick(['opus', 'claude-sonnet-5-5', 'x[1m]', 'bad model', '', '$x', '\u001b[1mfable'])), effortLevel: some(50, () => pick(['low', 'max', 'ultracode', 'minimal', '', 'unknown'])),
    projectName: pick(['work', 'a b']), projectPath: some(80, () => pick(['/work/a', 'work/b.c', '/work/b.c', '/work/none', '', 'work/a'])), transcriptPath: some(30, () => pick(['x.jsonl', 'term-1.jsonl', '.jsonl', 'a b.jsonl', 'plain', 'none.jsonl', 'plain/']).replace(/^/, `${home}/t/`)),
  };
  inputs.push(JSON.parse(JSON.stringify({ card, id: pick([sessionId, resumableIdOf(card as never)]) })));
}
const run = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n'), maxBuffer: 1 << 30, encoding: 'utf8', env: process.env });
const lines = run.stdout.split('\n').filter(Boolean);
// The fork and clone routes' own lines (apiRouter.ts), their Claude branch.
const copies = (c: any): (string | null)[] => {
  const title = (kind: string): string => `${kind} of ${c.title || c.projectName}`;
  const base = c.startupCommand || c.sshConfig?.command || 'claude';
  const bare = reconstructPermissionFlags(stripClaudeSessionName(stripClaudeSessionFlags(base)), c.permissionMode);
  return [appendSessionName(buildForkCommand(c, resumableIdOf(c)), title('Fork')),
    appendSessionName(applyClaudeLaunchFlags(bare, c.model, c.effortLevel, { replace: true }), title('Clone'))];
};
let noClone = 0;
let same = 0, left = 0, certain = 0, shown = 0;
inputs.forEach(({ card, id }, i) => {
  const c = card as never as { startupCommand?: string; title?: string; sshConfig?: { username?: string; command?: string } };
  const stored = c.startupCommand || (c.sshConfig?.username ? c.sshConfig.command : '') || 'claude';
  const want = JSON.stringify([buildResumeCommand(card as never, id), reconnectResumeLine(card as never, false) ?? relaunchLineOf(stored, c.title), resumableIdOf(card as never), buildStartupLaunchCommand(c.startupCommand, c.title), ...copies(card)]);
  const got = lines[i];
  if (got === undefined) return;
  if (JSON.parse(got)[0] === null) { left++; const g = JSON.parse(got); if (JSON.stringify(g.slice(2, 4)) === JSON.stringify(JSON.parse(want).slice(2, 4)) && g[4] === null && g[5] === null) same++; return; }
  // A card whose stored line is Codex's though its launch line is Claude's: Rust leaves its clone to Node.
  if (JSON.parse(got)[5] === null) { noClone++; const w = JSON.parse(want); w[5] = null; const from = c.startupCommand || c.sshConfig?.command || ''; if (/codex/i.test(from) && JSON.stringify(w) === got) same++; return; }
  const first = String(JSON.parse(want)[0]); if (first.includes("--resume '") && !first.includes(' || ')) certain++;
  if (want === got) same++;
  else if (shown++ < 4) console.log(`card ${JSON.stringify(card)} id ${id}\n node ${want}\n rust ${got}`);
});
console.log(`${same}/${inputs.length} cases match (${left} left to Node, ${certain} with the conversation on disk, ${noClone} clones left)`);
process.exit(same === inputs.length ? 0 : 1);
