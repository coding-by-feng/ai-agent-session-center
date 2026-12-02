// Random cards: Node's buildResumeCommand, reconnectResumeLine + relaunchLineOf and resumableIdOf against
// server/src/relaunch.rs.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { appendSessionName, applyClaudeLaunchFlags, reconstructPermissionFlags, stripClaudeSessionName } from '../../server/config.js';
import { buildForkCommand, stripClaudeSessionFlags, buildResumeCommand, buildStartupLaunchCommand, reconnectResumeLine } from '../../server/apiRouter.js';
import { resumableIdOf } from '../../server/sessionStore.js';
import { stripCodexLaunchFlags } from '../../server/codexNoDaemon.js';
import { agentKindOfCommand, extraAgentResumeLine } from '../../src/lib/agentKinds.js';
import { stripCentralLaunch } from '../../server/mcp/launch.js';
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
  () => `--settings '{"statusLine":{"type":"command","command":"~/.claude/hooks/dashboard-statusline.sh"}}'`, () => pick(['resume', 'fork']) + pick([` ${pick(IDS)}`, ` '${pick(IDS)}'`, ' --last', '', ' "a b"']), () => pick(['--no-daemon', '--no-alt-screen', '-s ses_abcdefgh', '--conversation x', '--prompt hi', '-c', 'run']), () => `${pick(['-m', '-c', '--config'])} ${pick(['gpt-6', `'model_reasoning_effort="high"'`, 'model_reasoning_effort=low', `'mcp_servers.aasc.tool_timeout_sec=120'`])}`, () => `--mcp-config ${pick([`'{"AASC_MCP_TOKEN"}'`, 'x'])}`,
  () => '$x', () => '—', () => "'",
])();
const command = (): string => {
  const head = pick(['claude', 'claude', 'claude', 'claude', '/usr/bin/claude', '/a/claude/bin/claude', 'CLAUDE', 'claude-x', 'FOO=1 claude', ' claude', 'env claude', 'zsh', 'codex', 'codex', '/claude/codex', '/x/codex', 'env codex', 'codexs', 'opencode', 'opencode', '/o/opencode', 'agy', 'agy', 'claudes', '']);
  let line = head;
  for (let n = rnd(5); n > 0; n--) line += pick([' ', ' ', ' ', '  ', '\t', '\u00a0']) + word();
  return line + pick(['', '', ' ']);
};
const inputs: { card: Record<string, unknown>; id: string }[] = [];
for (let i = 0; i < Number(cases); i++) {
  const sessionId = pick([...IDS, 'term-1-abc', 'pty-9', `x${IDS[0]}y`, 'ses_abcdefghij', 'ses_x', "it's", `${IDS[2]}'`]);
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
// The fork and clone routes' own lines (apiRouter.ts), and the restart route's refusal.
const startsWith = (command: string, cli: string): boolean => { const c = command.trim().toLowerCase(); return c ? new RegExp(`(?:^|\\s|/)${cli}(?:\\s|$)`).test(c) : cli === 'claude'; };
const others = (c: any, id: string): unknown[] => {
  const title = (kind: string): string => `${kind} of ${c.title || c.projectName}`;
  const base = c.startupCommand || c.sshConfig?.command || 'claude';
  const codex = (b: string): string => stripCodexLaunchFlags(b.replace(/^(\S*\/)codex/, 'codex')).replace(/\s+(?:resume|fork)(?:\s+--last)?(?:\s+'[^']*'|\s+"[^"]*"|\s+[a-zA-Z0-9_-]+)?/g, '').trim() || 'codex';
  const bare = startsWith(base, 'codex') ? codex(base) : reconstructPermissionFlags(stripClaudeSessionName(stripClaudeSessionFlags(base)), c.permissionMode);
  const launch = c.startupCommand || c.sshCommand || c.sshConfig?.command || '';
  const kind = agentKindOfCommand(launch), extra = kind === 'opencode' || kind === 'antigravity';
  return [appendSessionName(buildForkCommand(c, resumableIdOf(c)), title('Fork')),
    appendSessionName(applyClaudeLaunchFlags(bare, c.model, c.effortLevel, { replace: true }), title('Clone')),
    extra ? extraAgentResumeLine(kind, id) === null : (startsWith(launch, 'claude') || startsWith(launch, 'codex')) && !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(id), !extra];
};
// Node edits a line's quoted text too, and may leave half of it unquoted. Here it edits the line with that text hidden,
// and the text is put back: quoted runs with blanks, backslashes, controls or flags of their own.
const RUN = /(?:'[^']*(?:'|$)|"(?:\\[^]|[^"\\])*(?:"|\\?$)|\\[^]?|[^ \t\n\r;&|()'"\\])+/g;
const hideIn = (line: string | undefined, hidden: string[]): string | undefined => line?.replace(RUN, (word) => {
  const at = word.search(/['"]/);
  if (at < 0) return word;
  const run = word.slice(at), inner = run.length > 1 && run.endsWith(run[0]) ? run.slice(1, -1) : null;
  if (inner !== null && !inner.includes(run[0]) && !/[\s\x00-\x1f\x7f-\x9f\\]|--|^-/.test(inner)) return word;
  return `${word.slice(0, at)}'\ue000${hidden.push(run) - 1}\ue000'`;
});
const masked = (c: any, before = (line: string) => line, after = (line: string) => line): [any, (o: unknown) => unknown] => {
  const hidden: string[] = [], hide = (line: string | undefined, _: string[]) => { const l = hideIn(line && before(line), hidden); return l && after(l); };
  const card = { ...c, startupCommand: hide(c.startupCommand, hidden), sshCommand: hide(c.sshCommand, hidden), ...(c.sshConfig ? { sshConfig: { ...c.sshConfig, command: hide(c.sshConfig.command, hidden) } } : {}) };
  return [card, (o) => (typeof o === 'string' ? o.replace(/(['"])\ue000(\d+)\ue000\1/g, (_, __, i) => hidden[Number(i)]) : o)];
};
// buildResumeLine takes the first of the three lines, then strips it: nothing left of it is not the next one's turn.
const first = (c: any) => { const line = c.startupCommand || c.sshCommand || c.sshConfig?.command; return { ...c, startupCommand: line, sshCommand: line, ...(c.sshConfig ? { sshConfig: { ...c.sshConfig, command: line } } : {}) }; };
const again = (line: unknown) => (typeof line === 'string' ? stripCentralLaunch(line) : undefined);
// Node takes any text with a UUID in it for an id, and its patterns leave a quote of `--resume '<id>'` and eat the flag after
// `--fork-session`: here it gets neither.
const safeId = (id: string): string => (/^[A-Za-z0-9_-]+$/.test(id) ? id : 'x');
const stripAll = (line: string): string => line.replace(/(?<!--resume\s*)(\s+)--resume\s+'[^']*'(?!\w)/g, '$1--continue').replace(/(?<!--resume\s*)(\s+--fork-session)(?=(?:\s+--(?:resume\s+'[^']*'|(?:resume\s+\S+|continue)\b))*\s+(?!'[^']*'|--continue\b|--resume\s+\S)["'\-&|;<>()])/g, '$1 Z');
const strip = (line: string): string => (ownWord(line) === 'claude' ? stripAll(line) : line);
const each = (c: any, f: (line: string) => string): any => { const g = (l?: string) => (l ? f(l) : l); return { ...c, startupCommand: g(c.startupCommand), sshCommand: g(c.sshCommand), ...(c.sshConfig ? { sshConfig: { ...c.sshConfig, command: g(c.sshConfig.command) } } : {}) }; };
// The agent's bare name, which Rust starts from when the edits left something else of a line than its own words.
const ownWord = (line: string): string => { const kind = agentKindOfCommand(line); return kind === 'opencode' ? kind : kind === 'antigravity' ? 'agy' : startsWith(line, 'codex') ? 'codex' : startsWith(line, 'claude') ? 'claude' : line; };
const PLAIN = /^[A-Za-z0-9 ._\/:=—-]*$/;
let same = 0, certain = 0, shown = 0, bare = 0, refused = 0, plainLines = 0;
const ran: Record<string, number> = {};
const answers = (card: any, id: string, strips: boolean): unknown[] => {
    const [seen, back] = masked(card), [plain, backPlain] = masked(first(card), stripCentralLaunch), [cut, backCut] = masked(first(card), stripCentralLaunch, strips ? strip : undefined), [cutOne, backOne] = masked(card, undefined, strips ? (l) => (startsWith(l, 'codex') ? l : stripAll(l)) : undefined);
  const real = card as { startupCommand?: string; title?: string };
  const c = seen as { startupCommand?: string; title?: string; sshConfig?: { username?: string; command?: string } };
  const stored = c.startupCommand || (c.sshConfig?.username ? c.sshConfig.command : '') || 'claude';
  const line = stripCentralLaunch(backCut(buildResumeCommand(cut as never, safeId(id))) as string);
  const own = resumableIdOf(card as never);
  const reconnect = again(backCut(reconnectResumeLine({ ...cut, sessionId: card.sessionId } as never, false) ?? undefined)) ?? back(relaunchLineOf(stored, c.title));
  const [startSeen, startBack] = masked({ startupCommand: real.startupCommand });
  void plain; void backPlain;
  return [line, reconnect, own, back(startBack(buildStartupLaunchCommand(startSeen.startupCommand, real.title))), back(others(seen, safeId(id))[0]), backOne(others(cutOne, safeId(id))[1]), ...others(card, safeId(id)).slice(2)];
};
inputs.forEach(({ card, id }, i) => {
  const norm = (v: unknown): unknown => JSON.parse(JSON.stringify([v === undefined ? null : v]))[0];
  const got = JSON.parse(lines[i] ?? '[]'), asGiven = got.pop() as boolean[], c0 = card as any;
  const stored = [c0.startupCommand, c0.sshCommand, c0.sshConfig?.command];
  // Nothing, where neither the line nor its bare name can be typed.
  const held = asGiven.slice(6).some(Boolean);
  // The line as it was, where its bare name would lose what holds the agent back.
  const left = stored.flatMap((l, k) => (l && (asGiven[k] || asGiven[k + 3]) ? [l, stripCentralLaunch(l)] : [])).map((l) => JSON.stringify(l));
  const want = answers(card, id, true).map(norm), short = answers(each(card, (l) => ownWord(stripCentralLaunch(l))), id, true).map(norm);
  const given = (k: number): string => (k === 3 ? card.startupCommand : k < 2 || k === 4 ? [(card as any).startupCommand, (card as any).sshCommand, (card as any).sshConfig?.command].join(' ') : (card as any).startupCommand || (card as any).sshConfig?.command) as string ?? '';
  const ok = got.length === want.length && want.every((w, k) => {
    if (JSON.stringify(w) === JSON.stringify(got[k])) return true;
    const instead = k === 3 || (k === 5 && ownWord(given(5)) === given(5)) ? given(k) : short[k], last = k < 6 && left.includes(JSON.stringify(got[k])), none = k < 6 && k !== 2 && k !== 3 && got[k] === '' && held;
    if ((PLAIN.test(given(k)) && !/^claude-|--resume\s+(?:x-|-)|\s(?:resume|fork)(?:\s+--last)?\s+--\w+=/.test(given(k))) || (JSON.stringify(instead) !== JSON.stringify(got[k]) && !last && !none)) return false;
    if (none) refused++; else bare++; return true;
  });
  const line = String(want[0]);
  if (PLAIN.test(given(0))) plainLines++;
  if (line.includes("--resume '") && !line.includes(' || ')) certain++;
  const kind = agentKindOfCommand(line) ?? 'other'; ran[kind] = (ran[kind] ?? 0) + 1;
  if (ok) same++;
  else if (shown++ < 4) console.log(`card ${JSON.stringify(card)} id ${id}\n node ${JSON.stringify(want)}\n rust ${JSON.stringify(got)} as given ${JSON.stringify(asGiven)}`);
});
console.log(`${same}/${inputs.length} cases match (${certain} with the conversation on disk, ${plainLines} plain, ${bare} lines from the bare name, ${refused} not typed, ${JSON.stringify(ran)})`);
process.exit(same === inputs.length ? 0 : 1);
