// Random launch lines: Node's Codex flags, OpenCode / agy lines, central strip, status-line tap and model / effort
// flags against server/src/launch_kinds.rs and launch_line.rs. `REPO=<worktree>` when run from a copy.
import { spawnSync } from 'node:child_process';

const [bin, cases, seed, root] = process.argv.slice(2);
const load = (p: string): Promise<any> => import(`${root}/${p}`);
const codex = await load('server/codexNoDaemon.ts'), kinds = await load('src/lib/agentKinds.ts'), central = await load('server/mcp/launch.ts'), config = await load('server/config.ts');
const { readFileSync } = await import('node:fs');
const own = readFileSync(`${root}/server/sshManager.ts`, 'utf8');
// Not exported: read from the file itself, so a change there shows here.
const src = own.slice(own.indexOf('function apiKeyEnvForCommand'));
const apiKeyEnv = new Function('command', src.slice(src.indexOf('{') + 1, src.indexOf('\n}'))) as (c: string) => string;
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const maybe = <T,>(p: number, f: () => T): T | null => (rnd(100) < p ? f() : null);
const FLAGS = ['--no-daemon', '--no-alt-screen'];
const ID = '11111111-2222-4333-8444-555555555555';
const IDS = [ID, ID.toUpperCase(), `${ID}x`, `x${ID}`, `${ID.slice(1)}`, 'ses_abcdefgh', 'ses_abcdefg', `ses_${'a1Z'.repeat(22)}`, `ses_${'a'.repeat(64)}`, `ses_${'a'.repeat(65)}`, 'ses_abc-defgh', 'xses_abcdefgh', 'ses_abcdefgh\n', 'SES_abcdefgh', '', `${ID}\n`, ID.replace(/-/g, '_')];
const port = (): string => pick(['3333', '1', '65535', '3x', '']);
const mcp = (p: string): string => `{"mcpServers":{"aasc":{"type":"http","url":"http://127.0.0.1:${p}/mcp","headers":{"Authorization":"Bearer \${AASC_MCP_TOKEN}"}}}}`;
const bare = (t: string): string => t.replaceAll('"', '');
const quoted = (t: string): string => pick([`'${t}'`, t, bare(t), `'${bare(t)}'`, `"${t}"`, `'${t}`, `${t}'`]);
const CODEX_SET = [() => `mcp_servers.aasc.url="http://127.0.0.1:${port()}/mcp"`, () => 'mcp_servers.aasc.bearer_token_env_var="AASC_MCP_TOKEN"', () => 'mcp_servers.aasc.tool_timeout_sec=120', () => 'mcp_servers.aasc.startup_timeout_sec=20', () => 'mcp_servers.aasc.default_tools_approval_mode="approve"', () => 'mcp_servers.aasc.other=1', () => 'mcp_servers.mine.url="x"', () => 'mcp_servers.aasc'];
const CUT = ["'", '"', '\\', '\\ ', "\\'", '"a b"', "'a b'", '"a\\"b"', 'a\;b', '$x', '(', ')', '(x)', '—', ' ', ' ', '\u0085', '﻿', 'é', '😀'];
const VALUES = ['-m', '--model', '-c', '--config', '-a', '-C', '--cd', '--add-dir', '-s', '--sandbox', '-p', '--profile', '-i', '--image', '--enable', '--disable', '--remote', '--remote-auth-token-env', '--local-provider', '--ask-for-approval'];
const SUBS = ['resume', 'fork', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin', 'app-server', 'remote-control', 'app', 'completion', 'update', 'doctor', 'sandbox', 'debug', 'apply', 'a', 'queue', 'archive', 'delete', 'migrate-rollouts', 'unarchive', 'cloud', 'exec-server', 'features', 'help', 'mcp-server', 'proto', 'prompt'];
const OPEN = ['upgrade', 'update', 'uninstall', 'acp', 'api', 'debug', 'auth', 'mcp', 'plugin', 'models', 'stats', 'run', 'session', 'service', 'serve', 'mini', 'ses', '--standalone', '--standalonex', '--server', '--server=x', '--serverx', 'x'];
const word = (): string => pick<() => string>([
  () => pick(FLAGS), () => `${pick(FLAGS)}${pick(['x', '=1', ''])}`, () => pick(VALUES), () => `${pick(VALUES)}=x`, () => `${pick(VALUES)} ${pick(['gpt-6', ...FLAGS, 'resume', "'a b'"])}`, () => pick(SUBS), () => `${pick(['resume', 'fork'])} ${pick(["'" + ID + "'", ID, '--last', '"x y"', '--no-daemon'])}`,
  () => pick(OPEN), () => pick(CUT), () => pick(['-s ses_x', '-s=x', '--session x', '--session=x', '-c', '-cx', '--continue', '--conversation x', '--conversation=x', '-p hi', '-p=hi', '--prompt hi', '--print', '--print=x', '--prompt=']),
  () => `--mcp-config${pick([' ', '=', '  ', '\t', ''])}${quoted(mcp(port()))}`, () => `--mcp-config ${pick(['./mine.json', 'AASC_MCP_TOKEN', "'{x AASC_MCP_TOKEN}'"])}`, () => `${pick(['-c', '--config'])}${pick([' ', '=', '  '])}${quoted(pick(CODEX_SET)())}`,
  () => pick(['--settings x', '--settings=x', '--settingsx', '-n x', '--name "a b"', '--yolo', '--permission-mode plan']), () => `--model${pick([' ', '=', '  ', ''])}${pick(['opus', 'x[1m]', 'a b', '-x', ''])}`, () => `-m${pick([' ', '='])}${pick(['gpt-6', 'x[1m]'])}`, () => `${pick(['-c', '--config'])}${pick([' ', '='])}${pick([`'model_reasoning_effort="high"'`, '"model_reasoning_effort=\\"low\\""', 'model_reasoning_effort=high', `'model_reasoning_effort=x`, 'model=x'])}`, () => `--effort${pick([' ', '='])}high`,
])();
const SPACES = [' ', ' ', ' ', ' ', '  ', '\t', ' ', '\n', '\r', ''];
const HEADS = ['claude', 'claude', 'codex', 'codex', 'codex', 'opencode', 'agy', 'opencode', 'agy', '/x/codex', '/a/codex/b', 'CODEX', 'codex-x', 'codex_x', 'codexs', 'codex.', '/usr/bin/claude', '/o/opencode', 'OpenCode', '/o/agy', 'AGY', 'claudes', 'zsh', 'env codex', 'echo claude', '"codex"', "cd '/a b' && codex", 'x/codex=1/codex', '', ' codex', ' opencode', '\tagy', 'cd x && claude'];
const line = (): string => {
  let out = pick(HEADS);
  for (let n = rnd(7); n > 0; n--) out += pick(SPACES) + (rnd(6) ? word() : pick([' || ', ' && ', ';', '|', ' ; ', '&']) + pick(HEADS));
  return out + pick(['', '', '\r', ' ']);
};
const help = (): string => Array.from({ length: rnd(5) }, () => pick([...FLAGS, '--no-daemonx', '--no-alt-screen,', 'x--no-daemon', '--other']) ).join(pick([' ', '\n', ' ', '\u0085', ',']));
const pair = (): [boolean, boolean] => [rnd(2) === 0, rnd(2) === 0];
const inputs = Array.from({ length: Number(cases) }, () => [line(), pair(), pair(), maybe(70, () => pick(['opus', 'gpt-6', 'x[1m]', 'bad model', '', '$&', '\u001b[1mfable'])), maybe(70, () => pick(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'unknown', ''])), pick(IDS), help()] as const);
const of = (p: readonly [boolean, boolean]): string[] => FLAGS.filter((_, i) => p[i]);
const expected = ([l, add, remove, model, effort, id, h]: (typeof inputs)[number]): unknown[] => {
  const tap = config.applyStatusLineTap(l);
  return [codex.applyCodexLaunchFlags(l, { add: of(add), remove: of(remove) }), codex.stripCodexLaunchFlags(l), codex.hasCodexLaunch(l), codex.helpAdvertises(h, FLAGS[0]), codex.helpAdvertises(h, FLAGS[1]), kinds.withOpencodeStandalone(l),
    kinds.extraAgentFreshLine('opencode', l), kinds.extraAgentFreshLine('antigravity', l), kinds.extraAgentResumeLine('opencode', id, l), kinds.extraAgentResumeLine('antigravity', id, l), central.stripCentralLaunch(l), tap,
    config.applyClaudeLaunchFlags(l, model ?? undefined, effort ?? undefined, { replace: true }), config.applyClaudeLaunchFlags(l, model ?? undefined, effort ?? undefined), kinds.agentKindOfCommand(l), apiKeyEnv(l)];
};
const NAMES = ['codex flags', 'codex strip', 'codex has', 'help daemon', 'help screen', 'standalone', 'fresh opencode', 'fresh agy', 'resume opencode', 'resume agy', 'central', 'tap', 'replace', 'apply', 'kind', 'key'];
const run = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8', env: process.env });
if (run.status !== 0) console.log(run.stderr.slice(0, 600));
const lines = run.stdout.split('\n');
let same = 0, shown = 0; const changed: Record<string, number> = {}, differ: Record<string, number> = {};
inputs.forEach((input, i) => {
  const want = expected(input), got = lines[i] ? JSON.parse(lines[i]) : [];
  want.forEach((w, n) => { if (w !== input[0] && w !== null && w !== false) changed[NAMES[n]] = (changed[NAMES[n]] ?? 0) + 1; });
  if (JSON.stringify(want) === JSON.stringify(got)) { same++; return; }
  want.forEach((w, n) => { if (w !== got[n]) { differ[NAMES[n]] = (differ[NAMES[n]] ?? 0) + 1; if (shown++ < 6) console.log(`DIFFER ${NAMES[n]}\n in   ${JSON.stringify(input)}\n node ${JSON.stringify(w)}\n rust ${JSON.stringify(got[n])}`); } });
});
console.log(same === inputs.length ? `${same} match (${JSON.stringify(changed)})` : `${inputs.length - same} of ${inputs.length} DIFFER ${JSON.stringify(differ)}`);
process.exit(same === inputs.length ? 0 : 1);
