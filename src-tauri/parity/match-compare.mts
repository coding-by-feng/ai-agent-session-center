// Session matching: Node's own matchSession (server/sessionMatcher.ts, with the real pending links of
// sshManager.ts) against liteplus-server's Store::matched (examples/match_replay), on random states and
// hook sequences. Compares, after every hook: what it matched, what it re-keyed, and every card; at the
// end the pid map, pending resumes, pending links and title counters. Prints how often each way of
// matching was reached: a way at 0 was not checked. Only getTerminalByPtyChild (it runs ps) is replaced.
// Run from the repo: HOME, APP_USER_DATA = scratch, ps/pgrep/lsof stubbed (match-compare.sh).
import { execFileSync } from 'node:child_process';
import { writeFileSync, existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
if (!process.env.APP_USER_DATA || existsSync(`${process.env.HOME}/.claude`)) throw new Error('needs a scratch HOME and APP_USER_DATA');
const [bin, countArg, seedArg] = process.argv.slice(2);
const real = pathToFileURL('server/sshManager.ts').href;
const mock = `${process.env.APP_USER_DATA}/ssh-mock.mts`;
writeFileSync(mock, `export * from ${JSON.stringify(real)};\nexport const getTerminalByPtyChild = (pid) => globalThis.__parents.get(Number(pid)) ?? null;\n`);
let replaced = 0;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './sshManager.js' && ctx.parentURL?.includes('/sessionMatcher.')) { replaced++; return { url: pathToFileURL(mock).href, shortCircuit: true }; }
    return next(spec, ctx);
  },
});
const { matchSession } = await import(pathToFileURL('server/sessionMatcher.ts').href);
const ssh = await import(real);
if (!replaced) throw new Error('getTerminalByPtyChild was not replaced');
const NOW = 1_796_000_000_000;
Date.now = () => NOW;
let seed = Number(seedArg ?? 1);
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
const chance = (p: number) => rnd() < p;
const TERMS = ['term-1', 'term-2', 'term-3'], DIRS = ['/w/a', '/w/a/', '/w/b', '/', ''], PIDS = [11, 12, 13, 14];
const CLIS = ['claude', 'codex', 'Codex', 'antigravity', ''];
const EVENTS = ['SessionStart', 'SessionStart', 'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Stop', 'SessionEnd'];
const card = (id: string): any => {
  const s: any = { sessionId: id, projectPath: pick(DIRS), projectName: pick(['a', 'b']), title: pick(['', 'T']),
    status: pick(['idle', 'connecting', 'connecting', 'ended', 'working']), animationState: 'Idle', emote: null,
    startedAt: NOW - pick([0, 1000, 5000]), lastActivityAt: NOW - pick([0, 60_000, 60_001, 90_000]),
    endedAt: pick([null, NOW - 1000, NOW - 1_800_000, NOW - 1_799_999]), currentPrompt: 'x',
    promptHistory: chance(0.5) ? [{ text: pick(['hi', 'y'.repeat(40_000)]), timestamp: 1 }] : [], toolUsage: { Bash: 1 }, totalToolCalls: 1, model: 'm',
    toolLog: chance(0.3) ? [{ tool: 'Bash' }] : [], responseLog: chance(0.2) ? [{ text: 'r' }] : [],
    events: chance(0.5) ? [{ type: pick(['ServerRestart', 'Stop']), timestamp: 1, detail: '' }] : [],
    source: pick(['ssh', 'ssh', 'terminal']), cachedPid: pick([null, ...PIDS]), queueCount: 0,
    terminalId: pick([null, ...TERMS]) };
  if (chance(0.3)) s.lastTerminalId = pick([null, ...TERMS]);
  if (chance(0.5)) s.cliSource = pick(CLIS);
  if (chance(0.15)) s.isFork = true;
  if (chance(0.3)) s.isExternal = chance(0.7);
  if (chance(0.3)) s.startupCommand = pick(['', 'claude --resume x']);
  if (chance(0.3)) s.sshConfig = { host: pick(['h1', 'h2']) };
  if (chance(0.3)) s.previousSessions = Array.from({ length: pick([1, 5]) }, (_, i) => ({ sessionId: i ? `p${i}` : id, promptHistory: [] })).reverse();
  if (chance(0.3)) s.runtime = { model: 'm', ...(chance(0.7) ? { context: { pct: 1 }, contextAt: 5 } : {}) };
  if (chance(0.2)) s.subagents = [{ agentId: 'a' }];
  for (const k of ['pinned', 'muted', 'remark', 'accentColor', 'central', 'handsOff', 'opsTerminalId', 'sshCommand', 'agentType']) if (chance(0.15)) s[k] = `${k}-${id}`;
  // Several cards restored in one folder after a server restart: Priority 0.5's ambiguous cases.
  if (!id.startsWith('term-') && chance(0.35)) Object.assign(s, { projectPath: '/w/a', status: pick(['ended', 'ended', 'idle']), endedAt: NOW - 1000, terminalId: null, events: [{ type: 'ServerRestart', timestamp: 1, detail: '' }] });
  if (id.startsWith('term-')) { if (chance(0.85)) s.terminalId = id; if (chance(0.5)) s.status = 'connecting'; }
  return s;
};
const hook = (): any => {
  const h: any = { session_id: pick(['s1', 's2', 'n1', 'n2', 'n3']), hook_event_name: pick(EVENTS) };
  if (chance(0.9)) h.cwd = pick(DIRS);
  if (chance(0.55)) h.agent_terminal_id = pick([...TERMS, 'term-9']);
  if (chance(0.75)) h.tty_path = pick(['/dev/ttys1', '/dev/ttys1', '/dev/ttys1', null, '']);
  if (chance(0.5)) h.claude_pid = pick([...PIDS, '12', '0', 99]);
  if (chance(0.6)) h.cli_source = pick(CLIS);
  if (chance(0.08)) h.parent_session_id = 'p';
  for (const k of ['agent_name']) if (chance(0.06)) h[k] = k;
  for (const k of ['agent_type', 'team_name', 'agent_color', 'model', 'transcript_path', 'permission_mode', 'tmux', 'vscode_pid']) if (chance(0.2)) h[k] = `${k}-v`;
  if (chance(0.3)) h.term_program = pick(['iTerm.app', 'Apple_Terminal', 'odd']);
  return h;
};
const makeCase = () => {
  const ids = [...TERMS, 's1', 's2', 'external-12', 'old'].filter(() => chance(0.4));
  ids.sort(() => rnd() - 0.5);
  const sessions = Object.fromEntries(ids.map((id) => [id, card(id)]));
  const pids = ids.filter(() => chance(0.6)).map((id) => [id === 'external-12' ? 12 : pick(PIDS), id]);
  return { now: NOW, sessions, pids: [...new Map(pids as [number, string][])],
    resume: [...new Map(TERMS.filter(() => chance(0.2)).map((t) => [t, pick([...ids, 'gone'])]))],
    links: TERMS.filter(() => chance(0.3)).map((t) => [pick(DIRS.slice(0, 4)), t, pick(['claude', 'codex', ''])]),
    parents: PIDS.filter(() => chance(0.15)).map((p) => [p, pick(TERMS)]),
    hooks: Array.from({ length: 1 + Math.floor(rnd() * 4) }, hook) };
};
const reached: Record<string, number> = {};
const log = (await import(pathToFileURL('server/logger.ts').href)).default as any;
const WAYS: [string, RegExp][] = [['inherited', /^Ignored .* headless/], ['0 terminal', /pending resume \+ terminal/], ['0 folder', /pending resume \+ workDir/], ['0 ambiguous', /SKIP RESUME/],
  ['0.5', /AUTO-RESUME.*1 candidate/], ['0.5 ended first', /preferred ENDED/], ['0.5 ambiguous', /SKIP AUTO/], ['1', /\(via terminal ID\)/], ['1b', /terminalId scan, agent/], ['1.5', /same process new/], ['1.5 discovered', /discovered-card/],
  ['2', /\(via workDir link\)/], ['2 scan', /workDir link \+/], ['2 new', /NEW SSH/], ['3', /path scan, 1/], ['3 newest', /picked newest/], ['4', /PID fallback/], ['4.5 placeholder', /its placeholder/], ['4.5', /no SessionStart observed/],
  ['4.5 ambiguous', /SKIP terminal/], ['5', /EXTERNAL SESSION/], ['rejoin', /REJOINED/]];
for (const level of ['info', 'debug', 'warn']) log[level] = (_: string, m: string) => { for (const [w, re] of WAYS) if (re.test(m)) reached[w] = (reached[w] ?? 0) + 1; };
for (const [w] of WAYS) reached[w] = 0;
const drain = () => DIRS.slice(0, 4).flatMap((d) => { const out: string[][] = []; for (let t; (t = ssh.tryLinkByWorkDir(d, 'x')); ) out.push([t]); return out; });
const total = Number(countArg ?? 20000);
let bad = 0, done = 0, matches = 0;
const differences: string[] = [];
const sortedLinks = (l: string[]) => [...l].sort().join();
while (done < total) {
  const cases = Array.from({ length: Math.min(2000, total - done) }, makeCase);
  const expected = cases.map((c) => {
    const input = structuredClone(c);
    const sessions = new Map<string, any>(Object.entries(input.sessions));
    const pids = new Map(input.pids as [number, string][]);
    const resume = new Map(input.resume.map(([t, o]: any) => [t, { oldSessionId: o, timestamp: 0 }]));
    const counters = new Map<string, number>();
    (globalThis as any).__parents = new Map(input.parents as any);
    ssh.__resetPendingLinksForTest();
    for (const [d, t, cli] of input.links as any) ssh.__addPendingLinkForTest(d, { terminalId: t, host: 'h', createdAt: NOW, cli: cli || undefined });
    const steps: unknown[] = [];
    for (const h of input.hooks) {
      const s = matchSession(h, sessions as any, resume as any, pids, counters) as any;
      steps.push(s ? [s.sessionId, s.replacesId ?? null] : null);
      if (s) { matches++; delete s.replacesId; }
      // An undefined property and an absent one print the same, as in /api/sessions.
      steps.push(JSON.parse(JSON.stringify(Object.fromEntries(sessions))));
    }
    const size = ssh.__getPendingLinksSizeForTest();
    return { steps, pids: [...pids].sort((a, b) => a[0] - b[0]), resume: [...resume].map(([t, r]: any) => [t, r.oldSessionId]), links: drain().map((l) => l[0]), folders: size,
      counters: [...counters].sort((a, b) => (a[0] < b[0] ? -1 : 1)) };
  });
  const got = execFileSync(bin, { input: cases.map((c) => JSON.stringify(c)).join('\n') + '\n', maxBuffer: 2 ** 30 }).toString().trim().split('\n');
  if (got.length !== cases.length) throw new Error(`rust answered ${got.length} of ${cases.length}`);
  expected.forEach((e, i) => {
    done++;
    const g = JSON.parse(got[i]);
    const n = { ...e, links: sortedLinks(e.links) };
    const r = { steps: g.steps, pids: g.pids, resume: g.resume, links: sortedLinks(g.links.map((l: any) => l[1])), folders: new Set(g.links.map((l: any) => l[0])).size, counters: g.counters };
    if (JSON.stringify(n) === JSON.stringify(r)) return;
    bad++;
    if (differences.length < 2) {
      let at = e.steps.findIndex((s, k) => JSON.stringify(s) !== JSON.stringify(g.steps[k]));
      const part = at < 0 ? [JSON.stringify({ ...n, steps: 0 }), JSON.stringify({ ...r, steps: 0 })] : [JSON.stringify(e.steps[at]), JSON.stringify(g.steps[at])];
      let k = 0; while (part[0][k] === part[1][k]) k++;
      differences.push(`step ${at} hook ${JSON.stringify(cases[i].hooks[at >> 1])}\n  node …${part[0].slice(Math.max(0, k - 80), k + 160)}\n  rust …${part[1].slice(Math.max(0, k - 80), k + 160)}`);
    }
  });
}
for (const d of differences) process.stdout.write(`${d}\n`);
process.stdout.write(`${done - bad}/${done} cases match (${matches} hooks matched)\nreached: ${Object.entries(reached).map(([k, v]) => `${k} ${v}`).join(', ')}\n`);
process.exit(bad || Object.values(reached).includes(0) ? 1 : 0);
