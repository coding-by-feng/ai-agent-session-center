// The whole of Node's handleEvent (server/sessionStore.ts) against liteplus-server's Store::handle
// (examples/event_replay), on random states and hook sequences: every card after every hook, and
// what it re-keyed and removed. The store's private maps are exposed by a line appended as it loads;
// SQLite, the PTY list and timers are replaced, and no process is ever signalled. Run through
// event-compare.sh (scratch HOME and data folder, ps/pgrep/lsof stubbed).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
if (!process.env.APP_USER_DATA || existsSync(`${process.env.HOME}/.claude`)) throw new Error('needs a scratch HOME and APP_USER_DATA');
const [bin, countArg, seedArg] = process.argv.slice(2);
const G = globalThis as any;
const url = (f: string) => pathToFileURL(f).href;
const mock = (name: string, body: string) => { const f = `${process.env.APP_USER_DATA}/${name}-mock.mts`; writeFileSync(f, `export * from ${JSON.stringify(url(`server/${name}.ts`))};\n${body}\n`); return url(f); };
const ssh = mock('sshManager', 'export const getTerminalByPtyChild = () => null;\nexport const getTerminals = () => globalThis.__live.map((terminalId) => ({ terminalId }));');
const db = mock('db', 'export const upsertSession = () => {}; export const migrateSessionId = () => {}; export const insertFullPrompt = () => {}; export const getPromptsForSession = () => [];');
const swapped = new Set<string>();
registerHooks({
  resolve(spec, ctx, next) {
    const from = /\/server\/(sessionStore|sessionMatcher|approvalDetector|teamManager|subagentTracker)\.ts/.exec(ctx.parentURL ?? '')?.[1];
    if (from && spec === './sshManager.js') { swapped.add(`ssh:${from}`); return { url: ssh, shortCircuit: true }; }
    if (from && spec === './db.js') { swapped.add(`db:${from}`); return { url: db, shortCircuit: true }; }
    return next(spec, ctx);
  },
  load(u, ctx, next) {
    const r = next(u, ctx);
    if (/\/server\/sessionStore\.ts/.test(u)) { swapped.add('exposed'); return { ...r, source: `${r.source}\nglobalThis.__store = { sessions, pidToSession, pendingResume, projectSessionCounters, sessionAliases };\n` }; }
    if (/\/server\/teamManager\.ts/.test(u)) return { ...r, source: `${r.source}\nglobalThis.__teams = { teams, sessionToTeam, pendingSubagents };\n` };
    return r;
  },
});
const realKill = process.kill;
process.kill = ((pid: number, sig?: any) => { if (sig !== 0) throw new Error(`refused to signal ${pid}`); throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); }) as typeof realKill;
if (process.env.SHARE === '1') writeFileSync(`${process.env.APP_USER_DATA}/share-default.json`, '{"shareNewSessions":true}');
G.__live = [];
const timers = { setTimeout: G.setTimeout, setInterval: G.setInterval };
mkdirSync(`${process.env.HOME}/.claude/teams/crew`, { recursive: true });
writeFileSync(`${process.env.HOME}/.claude/teams/crew/config.json`, JSON.stringify({ members: { ann: { tmuxPaneId: '%1', color: 'red', backendType: '' } } }));
// Read only if a team name's path parts got through.
mkdirSync(`${process.env.HOME}/.claude/crew`, { recursive: true });
writeFileSync(`${process.env.HOME}/.claude/crew/config.json`, JSON.stringify({ members: { ann: { color: 'trap' } } }));
const idle = () => ({ unref() { return this; }, ref() { return this; }, hasRef: () => false, [Symbol.toPrimitive]: () => 0 });
const store = await (async () => { G.setInterval = idle; G.setTimeout = idle; return import(url('server/sessionStore.ts')); })();
const { forgetSubagentSession } = await import(url('server/subagentTracker.ts'));
const links = await import(url('server/sshManager.ts'));
if (!G.__store || !swapped.has('ssh:sessionStore') || !swapped.has('db:sessionStore')) throw new Error(`not wired: ${[...swapped]}`);
const NOW = 1_796_000_000_000;
Date.now = () => NOW;
const log = (await import(url('server/logger.ts'))).default as any;
const warned: string[] = [];
for (const l of ['info', 'debug', 'debugJson', 'warn', 'error']) log[l] = (_: string, m: string) => { if (l === 'error') warned.push(m); };
let seed = Number(seedArg ?? 1);
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
const chance = (p: number) => rnd() < p;
const TERMS = ['term-1', 'term-2'], DIRS = ['/w/a', '/w/a/', '/w/b'], IDS = ['s1', 's2', 'n1'];
const EVENTS = ['SessionStart', 'SessionStart', 'UserPromptSubmit', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Notification', 'Stop', 'Stop', 'SessionEnd', 'PreCompact', 'PostCompact', 'SubagentStart', 'SubagentStop'];
const card = (id: string): any => {
  const s: any = { sessionId: id, projectPath: pick(DIRS), projectName: pick(['a', 'b']), title: pick(['', 'T']), status: pick(['idle', 'connecting', 'ended', 'working', 'waiting', 'prompting', 'approval', 'input']),
    animationState: 'Idle', emote: null, startedAt: NOW - 1000, lastActivityAt: NOW - pick([0, 90_000]), endedAt: pick([null, NOW - 1000]), currentPrompt: pick(['', 'x']), promptHistory: chance(0.4) ? [{ text: 'hi', timestamp: 1 }] : [],
    toolUsage: {}, totalToolCalls: 0, model: pick(['', 'm']), subagentCount: pick([0, 1]), toolLog: [], responseLog: [], events: [], archived: 0, source: pick(['ssh', 'terminal']), pendingTool: null, waitingDetail: null, cachedPid: null, queueCount: 0, terminalId: pick([null, ...TERMS]) };
  if (chance(0.5)) s.cliSource = pick(['claude', 'codex', 'Codex', 'antigravity', '']);
  if (chance(0.35)) s.events = [{ type: 'ServerRestart', timestamp: 1, detail: '' }];
  if (chance(0.25)) s.startHeard = false;
  if (chance(0.2)) s.startupCommand = pick(['', 'claude --continue', 'codex']);
  if (chance(0.2)) s.sshCommand = pick(['claude', 'codex', 'bash']);
  if (chance(0.25)) s.isHistorical = true;
  if (chance(0.15)) s.interruption = { kind: 'overloaded' };
  if (chance(0.15)) s.promptSuggestion = { text: 'p' };
  if (chance(0.15)) s.userCancelledAt = 5;
  if (chance(0.15)) s.compacting = { since: 1, trigger: null };
  if (chance(0.1)) s.asleepAt = 5;
  for (const k of ['opsTerminalId', 'central', 'sshHost', 'remark']) if (chance(0.2)) s[k] = `${k}-${id}`;
  if (chance(0.2)) s.handsOff = true;
  if (chance(0.2)) s.sshConfig = { host: 'h', command: pick(['claude', 'codex']) };
  if (id.startsWith('term-')) { s.terminalId = id; if (chance(0.7)) s.status = 'connecting'; }
  return s;
};
const TOOLS: [string, any][] = [['Bash', { command: 'ls' }], ['Read', { file_path: '/f' }], ['AskUserQuestion', { questions: [{ question: 'q', options: [] }] }], ['ExitPlanMode', { plan: 'p' }], ['Odd', { a: 1 }]];
const hook = (): any => {
  const h: any = { session_id: pick(IDS), hook_event_name: pick(EVENTS) };
  if (chance(0.95)) h.cwd = pick(DIRS);
  if (chance(0.6)) h.agent_terminal_id = pick(TERMS);
  if (chance(0.85)) h.tty_path = pick(['/dev/ttys1', '/dev/ttys1', '/dev/ttys1', null]);
  if (chance(0.4)) h.claude_pid = pick([11, 12]);
  if (chance(0.6)) h.cli_source = pick(['claude', 'codex', 'antigravity', '']);
  if (chance(0.1)) h.startup_command = pick(['claude --model opus', "claude --model 'opus[1m]'", 'codex resume x']);
  if (chance(0.3)) h.permission_mode = pick(['default', 'plan', 'bypassPermissions']);
  if (chance(0.15)) h.parent_session_id = pick(IDS);
  if (chance(0.2)) h.agent_type = 'reviewer';
  if (chance(0.2)) h.agent_name = pick(['ann', 'bob']);
  if (chance(0.15)) h.team_name = pick(['crew', '../crew']);
  if (chance(0.2)) h.model = 'claude-opus';
  if (chance(0.3)) h.transcript_path = '/t/x.jsonl';
  const e = h.hook_event_name;
  if (e === 'UserPromptSubmit') h.prompt = pick(['hello', 'x'.repeat(20), '<task>tag', '', '/compact']);
  if (/Tool|Permission/.test(e)) { const [n, i] = pick(TOOLS); h.tool_name = n; h.tool_input = i; if (chance(0.8)) h.tool_use_id = pick(['t1', 't2']); }
  if (e === 'Stop') { if (chance(0.7)) h.last_assistant_message = pick(['done', 'Shall I proceed?', 'Reply **proceed** to build.', 'No need to reply proceed', 'Say `type proceed` x', 'x ```\nreply proceed\n```', 'a\n<oai-mem-citation>\nm\n</oai-mem-citation>\nb\n<oai-mem-citation>\nm\n</oai-mem-citation>', '回复 proceed', `Reply proceed ${'x'.repeat(590)}`, 'ok\n<oai-mem-citation>\nm\n</oai-mem-citation>', `Reply proceed\n<oai-mem-citation>${'m'.repeat(700)}`, 'see `<oai-mem-citation>`', '```\n<oai-mem-citation>', 'a <oai-mem-citation> </oai-mem-citation> b', 'Waiting for your explicit proceed', 'REPLY "go" or proceed']); if (chance(0.3)) h.stop_hook_active = chance(0.5); }
  if (e === 'SessionStart') h.source = pick(['startup', 'resume', 'clear', 'compact']);
  if (e === 'SessionEnd') h.reason = pick(['clear', 'prompt_input_exit', 'other']);
  if (e === 'Notification') { h.notification_type = pick(['permission_prompt', 'idle_prompt']); h.message = 'm'; }
  if (/Compact/.test(e)) h.trigger = pick(['auto', 'manual']);
  return h;
};
// A team's life: subagents announced by several parents, their sessions starting, members ending.
const teamCase = () => ({ now: NOW, share: process.env.SHARE === '1', sessions: Object.fromEntries(IDS.map((id) => [id, { ...card(id), terminalId: null, projectPath: pick(['/w/a', '/w/a/x', '/w/b']) }])), live: [], hooks: Array.from({ length: 8 }, () => {
  const h = { ...hook(), hook_event_name: pick(['SubagentStart', 'SubagentStart', 'SessionStart', 'SessionStart', 'SessionEnd', 'PostToolUse']), agent_type: pick(['reviewer', 'tester', 'writer']), reason: pick(['clear', 'other']) };
  for (const k of ['agent_terminal_id', 'claude_pid', 'cwd', 'startup_command']) delete h[k];
  return h;
}) });
const makeCase = () => {
  if (chance(0.15)) return teamCase();
  const ids = [...TERMS, 's1', 's2'].filter(() => chance(0.5)).sort(() => rnd() - 0.5);
  return { now: NOW, share: process.env.SHARE === '1', sessions: Object.fromEntries(ids.map((id) => [id, card(id)])), live: TERMS.filter(() => chance(0.5)), hooks: Array.from({ length: 1 + Math.floor(rnd() * 4) }, hook) };
};
// Request ids are random: one mask for both sides, by first appearance in the case.
// `cliSource` and `central` are compared by value only: Node sets them to undefined at times, which fixes their place
// among the keys without printing it.
const placed = (steps: any[]) => steps.map((s, i) => (i % 2 === 0 ? s : Object.fromEntries(Object.entries(s).map(([id, { cliSource, central, ...c }]: any) => [id, { ...c, cliSource, central }]))));
const masked = (v: unknown) => { const m = new Map<string, string>(); return JSON.stringify(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => m.get(u) ?? (m.set(u, `<id${m.size + 1}>`), m.get(u)!)); };
const total = Number(countArg ?? 10000);
let bad = 0, done = 0, absorbed = 0, revived = 0, rekeyed = 0;
const fields = new Map<string, { n: number; example: string }>();
while (done < total) {
  const cases = Array.from({ length: Math.min(1000, total - done) }, makeCase);
  const expected = cases.map((c) => {
    const st = G.__store;
    for (const k of ['sessions', 'pidToSession', 'pendingResume', 'projectSessionCounters', 'sessionAliases']) st[k].clear();
    links.__resetPendingLinksForTest();
    G.__teams.teams.clear(); G.__teams.sessionToTeam.clear(); G.__teams.pendingSubagents.length = 0;
    for (const id of [...TERMS, ...IDS]) forgetSubagentSession(id);
    for (const [id, s] of Object.entries(structuredClone(c.sessions))) st.sessions.set(id, s);
    G.__live = c.live;
    const steps: unknown[] = [];
    for (const h of c.hooks) {
      const ids = new Set(st.sessions.keys());
      st.sessionAliases.clear();
      const r = store.handleEvent(structuredClone(h));
      const replaced = [...st.sessionAliases][0] ?? null;
      const gone = [...ids].filter((k) => !st.sessions.has(k) && k !== replaced?.[0]);
      if (replaced) rekeyed++;
      if (r && gone.length) absorbed++;
      steps.push([r?.session?.sessionId ?? null, replaced, gone, r?.team ?? null], JSON.parse(JSON.stringify(Object.fromEntries(st.sessions))));
      if (r?.session?.events?.some((e: any) => e.type === 'AutoRevived')) revived++;
    }
    return steps;
  });
  const got = execFileSync(bin, { input: cases.map((c) => JSON.stringify(c)).join('\n') + '\n', maxBuffer: 2 ** 30 }).toString().trim().split('\n');
  if (got.length !== cases.length) throw new Error(`rust answered ${got.length} of ${cases.length}`);
  expected.forEach((e, i) => {
    done++;
    const a = masked(placed(e as any[])), b = masked(placed(JSON.parse(got[i])));
    if (a === b) return;
    bad++;
    const [x, y] = [JSON.parse(a), JSON.parse(b)];
    const k = x.findIndex((s: any, j: number) => JSON.stringify(s) !== JSON.stringify(y[j]));
    const note = (f: string, p: unknown, q: unknown) => { const v = fields.get(f) ?? { n: 0, example: `${JSON.stringify(c_(cases[i].hooks[k >> 1]))}\n     node ${JSON.stringify(p)?.slice(0, 220)}\n     rust ${JSON.stringify(q)?.slice(0, Number(process.env.LONG ?? 220))}` }; v.n++; fields.set(f, v); };
    const c_ = (h: unknown) => h;
    if (k % 2 === 0) return note('(matched, re-keyed, removed)', x[k], y[k]);
    let found = false;
    for (const id of new Set([...Object.keys(x[k]), ...Object.keys(y[k])])) {
      const [p, q] = [x[k][id] ?? {}, y[k][id] ?? {}];
      for (const f of new Set([...Object.keys(p), ...Object.keys(q)])) if (JSON.stringify(p[f]) !== JSON.stringify(q[f])) { found = true; note(f, p[f], q[f]); }
    }
    const order = (st: any) => [Object.keys(st).join(), ...Object.entries(st).flatMap(([n, v]: any) => Object.keys(v).map((key) => `${n}.${key}`))];
    const [p, q] = [order(x[k]), order(y[k])], d = p.findIndex((key, j) => key !== q[j]);
    if (!found) note('(order of keys or cards)', [p.slice(d, d + 5), x[k][p[d]?.split('.')[0]]?.events], [q.slice(d, d + 5), JSON.stringify(cases[i]).slice(0, 4000)]);
  });
}
for (const [f, { n, example }] of [...fields].sort((a, b) => b[1].n - a[1].n).slice(0, Number(process.env.TOP ?? 12))) process.stdout.write(`${n}× ${f}: ${example}\n`);
process.stdout.write(`${done - bad}/${done} cases match (re-keyed ${rekeyed}, absorbed ${absorbed}, revived ${revived}, errors ${warned.length}${warned[0] ? `: ${warned[0].slice(0, 120)}` : ''})\n`);
process.exit(bad || !absorbed || !revived ? 1 : 0);
