// Node's timers against liteplus-server's (examples/timers_replay): the screen readers, startAutoIdle's
// tick with a terminal behind the card, startApprovalTimer's callback and startMonitoring's pass, on
// random cards and screens. Run through timers-compare.sh. No process is ever signalled.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
const [bin, countArg, seedArg] = process.argv.slice(2);
const G = globalThis as any;
const url = (f: string) => pathToFileURL(f).href;
const mock = `${process.env.APP_USER_DATA}/ssh-mock.mts`;
writeFileSync(mock, `export * from ${JSON.stringify(url('server/sshManager.ts'))};\nexport const getTerminalForSession = (id) => (globalThis.__linked.includes(id) ? 'term-x' : null);\n`);
let swapped = false;
registerHooks({ resolve(spec, ctx, next) { if (spec === './sshManager.js' && /processMonitor\.ts/.test(ctx.parentURL ?? '')) { swapped = true; return { url: url(mock), shortCircuit: true }; } return next(spec, ctx); }, load(u, ctx, next) { const r = next(u, ctx); return /\/server\/sessionStore\.ts/.test(u) ? { ...r, source: `${r.source}\nglobalThis.__store = { sessions, statusUnderSubagentDialog, isAwaitingAnswerOnTerminal, releaseAnsweredDialog };\n` } : r; } });
const NOW = 1_796_000_000_000;
let alive = 0, fn: any = null, timer: any = null;
process.kill = ((pid: number, sig?: any) => { if (sig !== 0) throw new Error(`refused to signal ${pid}`); if (pid !== alive) throw new Error('ESRCH'); return true; }) as typeof process.kill;
const [{ startAutoIdle, stopAutoIdle }, { startApprovalTimer, isAgentBusyOutput }, { dialogClosedAndBusy }, { startMonitoring, stopMonitoring }, act, { stripAnsi }, { stripTerminalReplies }] = await Promise.all(['autoIdleManager', 'approvalDetector', 'dialogCloseWatch', 'processMonitor', 'terminalActivity', '../src/lib/ansi', 'terminalReplies', 'sessionStore'].map((m) => import(url(`server/${m}.ts`))));
if (!swapped) throw new Error('terminal link not replaced');
const logger = (await import(url('server/logger.ts'))).default as any;
// The session store starts its own timers as it loads.
stopAutoIdle(); stopMonitoring();
if (!G.__store) throw new Error('session store not exposed');
for (const l of ['info', 'debug', 'debugJson', 'warn']) logger[l] = () => {};
Date.now = () => NOW;
G.setInterval = (f: any) => { fn = f; return 1; };
G.setTimeout = (f: any) => { timer = f; return 1; };
let seed = Number(seedArg ?? 1) >>> 0;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
const chance = (p: number) => rnd() < p;
const words = ['Do you want to', 'Doyouwantto', 'Would you like to', 'Esc to cancel', 'esctocancel', 'Enter to select', 'press ENTER to confirm', 'Allow command?', 'Allow commandX', 'esc to interrupt', 'Esc to\x1b[1Cinterrupt', 'esctointerrupt', '(2m 44s · ↓ 6.8k tokens', '(1h 2m 3s thinking', '(5s esc to interrupt', '(5s', '( 7 S · TOKEN', '(5sx tokens', '(5sé tokens', '(5ſ tokens', '(5s toKens', '(5s thinKing', '(٥s tokens', '(1m2s a)b tokens', '(9s\ntokens', '(9s\r tokens', '(3m thinking', '(\u00853s tokens', '(﻿3s tokens', 'tokens', ')', '\n', '\r\n', '\r', ' ', 'é', '😀', '\x1b[2K', '\x1b[1;31m', '\x1b]0;t\x07', '\x1b]0;t\x1b\\', '\x1b]8', '\x1b(B', '\x1bM', '\x1b[', '\x1b[?25h', '\x1b[I', '\x1b[O', '\x1b[?1;2c', '\x1b[>0c', '\x1b[12;3R', '\x1b[?2026;2$y', '\x1b[4$y', '\x1b[?u', '\x1b[?1u', '\x1b[8;24;80t', '\x1b[8;t', '\x1bP>|x\ny\x1b\\', '\x1bP\x07', '\x1b\\', '\x1b[A', '\x1bOP', '\x1b[1;5C', '\x1b[٣;1R', '\x1b]11;a\nb\x07', 'x'.repeat(100), 'y'.repeat(590), '😀'.repeat(299), 'z'.repeat(2900)];
// A cue or a dialog line starting exactly on, or one character either side of, how far back each reader looks.
const edge = () => { const cue = pick(['esctointerrupt', '(5s tokens', 'Esc to cancel']); return cue + 'z'.repeat(pick([600, 3000]) - cue.length + pick([-1, 0, 1])); };
const screen = () => chance(0.05) ? edge() : Array.from({ length: Math.floor(rnd() * 7) }, () => pick(words)).join('');
const TERMS = ['term-1', 'term-2', 'term-3'];
const card = (id: string): any => {
  const s: any = { sessionId: id, status: pick(['idle', 'connecting', 'ended', 'working', 'working', 'waiting', 'prompting', 'prompting', 'approval', 'approval', 'input']), animationState: 'Idle', emote: pick([null, 'Wave']), lastActivityAt: NOW - pick([0, 29_999, 30_000, 30_001, 300_000, 300_001, 600_001, 900_001]), startedAt: 1, endedAt: null, events: Array.from({ length: pick([0, 1, 49, 50]) }, (_, i) => ({ type: 'E', timestamp: i, detail: '' })), source: pick(['ssh', 'ssh', 'terminal']), pendingTool: pick([null, 'Read', 'Bash', 'Task', 'WebFetch', 'AskUserQuestion', 'ExitPlanMode']), pendingToolDetail: pick([null, '', 'ls -la']), waitingDetail: pick([null, 'Approve x']), cachedPid: pick([null, 0, 11, 12, 13]), cliSource: pick(['claude', 'codex', null]) };
  if (chance(0.8)) s.terminalId = pick([...TERMS, null, '']);
  if (chance(0.3)) s.lastTerminalId = 'term-old';
  if (chance(0.6)) s.approvalSource = pick(['timer', 'timer', 'permission_request', null]);
  if (chance(0.5)) s.pendingRequest = pick([null, { source: 'timer', id: 'r1' }, { source: 'permission_request', id: 'r2' }, { source: 'pre_tool_use', id: 'r3' }]);
  if (chance(0.5)) s.subagents = [{ agentId: 'a', status: pick(['working', 'done']), startedAt: 1, steps: [] }];
  return s;
};
const guessMask = (t: string) => t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>');
const inputs: any[] = [], expected: string[] = [];
const count: Record<string, number> = { screen: 0, busy: 0, closed: 0, tick: 0, undone: 0, held: 0, fire: 0, fired: 0, dead: 0, ended: 0, replies: 0, answer: 0, released: 0 };
const total = Number(countArg ?? 8000);
for (let i = 0; i < total; i++) {
  const kind = pick(['screen', 'tick', 'fire', 'dead', 'answer']);
  count[kind]++;
  if (kind === 'screen') {
    const text = screen();
    const r = [isAgentBusyOutput(text), dialogClosedAndBusy(text), stripAnsi(text), stripTerminalReplies(text)];
    if (r[3] !== text) count.replies++;
    if (r[0]) count.busy++; if (r[1]) count.closed++;
    inputs.push({ kind, text }); expected.push(JSON.stringify(r));
    continue;
  }
  const ids = ['s1', 's2', 's3'].slice(0, 1 + Math.floor(rnd() * 3));
  const input: any = { kind, now: NOW, sessions: Object.fromEntries(ids.map((id) => [id, card(id)])), terminals: Object.fromEntries(TERMS.map((t) => [t, { tail: chance(0.8) ? screen() : undefined, printed: pick([undefined, NOW, NOW - 29_999, NOW - 30_000, NOW - 30_001, NOW - 999_999]) }])), armed: [pick(ids)], linked: ids.filter(() => chance(0.3)), alive: pick([11, 12, 99]) };
  // The Rust store keeps a card's request beside it, from the hook that opened it: a loaded card has none.
  if (kind === 'fire') for (const s of Object.values<any>(input.sessions)) delete s.pendingRequest;
  if (kind === 'answer') { input.armed = [pick(TERMS)]; input.held = ids.filter(() => chance(0.5)); }
  const wire = JSON.stringify(input);
  const c = JSON.parse(wire);
  const sessions = new Map<string, any>(Object.entries(c.sessions));
  const told: unknown[] = [];
  const tail = (s: any) => (s.terminalId ? c.terminals[s.terminalId]?.tail || null : null);
  act.resetTerminalActivity();
  for (const t of TERMS) if (c.terminals[t].printed !== undefined) act.noteTerminalOutput(t, c.terminals[t].printed);
  if (kind === 'tick') {
    startAutoIdle(sessions, (ch: any[]) => ch.forEach((s) => { told.push(s.sessionId); if (s.status === 'working') count.undone++; }), tail); fn(); stopAutoIdle();
    if ([...sessions.values()].some((s) => s.status === 'prompting' && NOW - s.lastActivityAt > 30_000)) count.held++;
  } else if (kind === 'fire') {
    const id = c.armed[0], s = sessions.get(id), keep = [s.pendingTool, s.pendingToolDetail];
    startApprovalTimer(id, s, 'Read', '', async (x: any) => { told.push(x.sessionId); count.fired++; }, (k: string) => sessions.get(k), tail, null);
    [s.pendingTool, s.pendingToolDetail] = keep; await timer();
  } else if (kind === 'answer') {
    const st = G.__store, terminal = c.armed[0];
    st.sessions.clear(); for (const [id, s] of sessions) st.sessions.set(id, s);
    for (const id of c.held) st.statusUnderSubagentDialog.set(sessions.get(id), 'working');
    told.push(st.isAwaitingAnswerOnTerminal(terminal));
    if (st.releaseAnsweredDialog(terminal)) { count.released++; told.push([...sessions.values()].find((s) => s.terminalId === terminal).sessionId); }
    for (const id of c.held) told.push(st.statusUnderSubagentDialog.has(sessions.get(id)));
    st.sessions.clear();
  } else {
    alive = c.alive; G.__linked = c.linked;
    startMonitoring(sessions, new Map(), (id: string, s: any) => { s.pendingTool = null; s.pendingToolDetail = null; s.waitingDetail = null; }, () => {}, async (m: any) => { told.push(JSON.parse(JSON.stringify(m.session))); count.ended++; }); await fn(); stopMonitoring();
    // A pid that is no pid is also forgotten by Node; nothing reads it.
  }
  inputs.push(wire); expected.push(guessMask(JSON.stringify([Object.fromEntries(sessions), told])));
}
const got = execFileSync(bin, { input: inputs.map((i) => (typeof i === 'string' ? i : JSON.stringify(i))).join('\n') + '\n', maxBuffer: 2 ** 30 }).toString().split('\n').filter(Boolean).map(guessMask);
let same = 0, shown = 0;
expected.forEach((e, i) => { if (e === got[i]) { same++; return; } if (shown++ < 4) { let k = 0; while (e[k] === got[i]?.[k]) k++; const inp = typeof inputs[i] === 'string' ? inputs[i] : JSON.stringify(inputs[i]); process.stdout.write(`${inp.slice(0, 300)}\n node …${e.slice(Math.max(0, k - 160), k + 160)}\n rust …${got[i]?.slice(Math.max(0, k - 160), k + 160)}\n`); } });
process.stdout.write(`${same}/${total} cases match (${Object.entries(count).map(([k, v]) => `${k} ${v}`).join(', ')})\n`);
process.exit(same === total && Object.values(count).every((n) => n > 0) ? 0 : 1);
