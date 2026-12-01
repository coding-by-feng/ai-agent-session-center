// Node's plan-usage service (server/planUsageService.ts, its real codec) against liteplus-server's
// (examples/plan_replay): random cards, reads of each CLI's files, hooks and syncs; every card after
// every step. Run through plan-compare.sh (scratch HOME and data folder).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
if (!process.env.APP_USER_DATA || existsSync(`${process.env.HOME}/.claude`)) throw new Error('needs a scratch HOME and APP_USER_DATA');
const [bin, countArg, seedArg] = process.argv.slice(2);
const svc = await import('../../server/planUsageService.ts');
const { planCliOf } = await import('../../server/planUsageCodec.ts');
const log = (await import('../../server/logger.ts')).default as any;
for (const l of ['info', 'debug', 'debugJson', 'warn', 'error']) log[l] = () => {};
const NOW = 1_796_000_000_000, MIN = 60_000, HOUR = 60 * MIN;
let clock = NOW;
Date.now = () => clock;
let seed = Number(seedArg ?? 1);
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
const chance = (p: number) => rnd() < p;
const RESETS = [NOW + 2 * HOUR, NOW + 2 * HOUR + 4 * MIN, NOW + 2 * HOUR + 5 * MIN, NOW + 7 * HOUR, NOW + 15 * 24 * HOUR, NOW - HOUR, null];
const win = (minutes: number) => ({ minutes, usedPercent: pick([0, 1, 5, 5.2, 12.5, 20, 60, 100]), resetsAt: pick([RESETS[0], RESETS[0], RESETS[0], ...RESETS]) });
const reading = (cli: string, now: number) => {
  const o: any = { cli, windows: [win(300), win(10080)].filter(() => chance(0.85)) };
  if (chance(0.3)) o.plan = pick(['max', 'pro']);
  if (chance(0.1)) o.limitReached = true;
  o.asOf = now + pick([0, 0, 0, -1000, -2 * MIN, -5 * MIN, -5 * MIN - 1, -7 * HOUR, 4 * MIN, 5 * MIN, 5 * MIN + 1]);
  if (chance(cli === 'claude' ? 0.9 : 0.3)) o.source = pick(['s1', 's2', 's3']);
  return o;
};
const card = (id: string): any => {
  const s: any = { sessionId: id, status: pick(['idle', 'working', 'waiting', 'ended']), model: pick(['', '', 'claude-opus', 'OPUS', 'gpt-5', 'o3-mini', 'sonnet', 'm']), events: pick([[], [], [{ type: 'SessionStart' }], [{ type: 'CodexTurn' }], [{ type: 'agent-turn-complete' }], [{ type: 'PreToolUse' }, 'x', { type: 5 }], [{ type: 'ServerRestart' }]]) };
  if (chance(0.5)) s.cliSource = pick(['claude', 'codex', 'Codex', 'antigravity', '', 5]);
  if (chance(0.3)) s.startupCommand = pick(['claude --x', '/bin/codex', 'claudette', 'bash', 'ssh h', 'x/claude', 5]);
  if (chance(0.15)) s.sshCommand = pick(['codex', 'CLAUDE -c']);
  if (chance(0.15)) s.sshConfig = pick<any>([{ command: 'codex' }, { command: 'claude' }, {}, null, 'codex']);
  if (chance(0.25)) s.planUsage = reading(pick(['claude', 'codex']), NOW);
  if (s.planUsage) { delete s.planUsage.source; if (chance(0.5)) s.planUsage.asOf = NOW + pick([30 * 24 * HOUR, 5 * MIN, 5 * MIN + 1]); }
  if (chance(0.1)) s.planUsage = pick<any>([null, 0, '']);
  return s;
};
const makeCase = () => {
  const ids = ['a', 'b', 'c'].slice(0, 1 + Math.floor(rnd() * 3));
  let now = NOW;
  const steps = Array.from({ length: 4 + Math.floor(rnd() * 8) }, (): any => {
    now += pick([0, 1000, 15_000, 3 * MIN, 6 * MIN, HOUR, 3 * HOUR, 25 * HOUR, 80 * HOUR]);
    const k = rnd(), cli = pick(['claude', 'claude', 'claude', 'codex']);
    if (k < 0.75) return { op: chance(0.2) ? 'sync' : 'read', cli, now, failed: chance(0.1), said: Array.from({ length: Math.floor(rnd() * 4) }, () => reading(cli, now)) };
    if (k < 0.88) return { op: 'attach', id: pick(ids), now };
    return k < 0.91 ? { op: 'live', now } : { op: 'end', id: pick(ids), status: pick(['ended', 'idle', 'idle']), now };
  });
  // One session, read again and again as its numbers move: what tells a new reply or an early reset.
  if (chance(0.5)) { let at = NOW; const slow = chance(0.2); for (const s of steps) { at += pick([15_000, 3 * MIN, HOUR, ...(slow ? [40 * HOUR, 40 * HOUR, 40 * HOUR] : [])]); s.now = at; if (s.said && s.cli === 'claude') s.said = ['s1', 's2'].filter(() => chance(0.8)).map((source) => ({ cli: 'claude', windows: [{ minutes: 300, usedPercent: pick([2, 5, 40, 45, 60]), resetsAt: pick([RESETS[0], RESETS[0], RESETS[1]]) }], asOf: at - pick([0, 1000, 2 * MIN]), source })); } }
  return { sessions: Object.fromEntries(ids.map((id) => [id, card(id)])), steps };
};
const total = Number(countArg ?? 10000);
let bad = 0, done = 0, shown = 0;
const seen = { changed: 0, attached: 0, moved: 0, live: 0 };
const same = (v: unknown) => JSON.stringify(v);
while (done < total) {
  const cases = Array.from({ length: Math.min(1000, total - done) }, makeCase);
  const expected: unknown[][] = [];
  for (const c of cases) {
    clock = NOW;
    const sessions = new Map<string, any>(Object.entries(structuredClone(c.sessions)));
    const isLive = (s: any) => s.status !== 'ended';
    let step: any, changed: string[] = [];
    const source = (cli: 'claude' | 'codex') => [{ cli, read: async () => structuredClone(step.said) }, { cli, read: async () => { if (step.failed) throw new Error('planted'); return []; } }];
    const host = { liveClis: () => new Set<any>(), apply(cli: any, usage: any) { changed = svc.applyUsageToSessions(sessions.values() as any, cli, usage, isLive as any).map((s: any) => s.sessionId); } };
    const service = svc.createPlanUsageService(host as any, [...source('claude'), ...source('codex')] as any);
    const steps: unknown[] = [];
    for (step of c.steps) {
      clock = step.now; changed = [];
      let answer: unknown = null;
      if (step.op === 'read') { await service.refresh(step.cli); answer = [changed]; }
      else if (step.op === 'sync') { const r = await service.sync(step.cli); answer = [changed, r.asOf, r.changed]; seen.moved += Number(r.changed); }
      else if (step.op === 'live') { answer = [...new Set([...sessions.values()].filter(isLive).map((s) => planCliOf(s)).filter(Boolean))].sort().join(); seen.live += Number(answer !== ''); }
      else if (step.op === 'end') { sessions.get(step.id).status = step.status; }
      else { const s = sessions.get(step.id), cli = planCliOf(s), known = cli && service.latest(cli); if (known) seen.attached += svc.applyUsageToSessions([s], cli!, known, isLive as any).length; }
      seen.changed += changed.length;
      steps.push(answer, JSON.parse(JSON.stringify(Object.fromEntries(sessions))));
    }
    expected.push(steps);
  }
  const got = execFileSync(bin, { input: cases.map((c) => JSON.stringify(c)).join('\n') + '\n', maxBuffer: 2 ** 30 }).toString().trim().split('\n');
  if (got.length !== cases.length) throw new Error(`rust answered ${got.length} of ${cases.length}`);
  expected.forEach((e, i) => {
    done++;
    if (same(e) === same(JSON.parse(got[i]))) return;
    bad++;
    if (shown++ < Number(process.env.TOP ?? 3)) { const g = JSON.parse(got[i]), k = e.findIndex((x, j) => same(x) !== same(g[j])); process.stdout.write(`step ${k >> 1} ${same(cases[i].steps[k >> 1])?.slice(0, 700)}\n  node ${same(e[k])?.slice(0, 900)}\n  rust ${same(g[k])?.slice(0, 900)}\n`); }
  });
}
process.stdout.write(`${done - bad}/${done} cases match (${JSON.stringify(seen)})\n`);
process.exit(bad || Object.values(seen).some((n) => n < 20) ? 1 : 0);
