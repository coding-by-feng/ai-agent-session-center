// Which sessions may sleep or are worth closing, the memory sample and the history's resume plan: random input
// through the TypeScript and the Rust port. Args: replay binary, cases, seed, repo, scratch folder.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [bin, count, seed0, repo, dir] = process.argv.slice(2), N = Number(count);
const home = process.env.HOME!, root = join(home, '.claude/projects');
if (!home.endsWith('/home') || !dir.startsWith(join(home, '..'))) throw new Error('HOME is not the scratch one');
process.env.AASC_SESSION_SLEEP_FILE = join(dir, 'sleep.json');
const Z = await import(join(repo, 'server/sessionSleep.ts')), C = await import(join(repo, 'server/closeSuggestions.ts'));
const M = await import(join(repo, 'server/sessionMemory.ts')), H = await import(join(repo, 'server/historyResume.ts'));
let seed = Number(seed0);
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (n: number) => Math.floor(rnd() * n), pick = <T,>(a: readonly T[]): T => a[int(a.length)], chance = (p: number) => rnd() < p;
const NOW = 1_900_000_000_000, MIN = 60_000;
const IDS = ['0a1b2c3d-0000-4000-8000-00000000000a', '0A1B2C3D-0000-4000-8000-00000000000B', 'term-1', 'x', '0a1b2c3d-0000-4000-8000-00000000000g', '0a1b2c3d_0000-4000-8000-00000000000a', '0a1b2c3d-0000-4000-8000-00000000000a1', '10', '2'];
const TERMS = ['t1', 't2', 't3', '4', ''];
const QUIET = [15, 30, 60, 240, 1440, 10080];
const ago = () => pick([undefined, null, 0, NOW, ...QUIET.flatMap((m) => [NOW - m * MIN, NOW - m * MIN + 1, NOW - m * MIN - 1]), NOW - int(20_000) * MIN, NOW + 5, 12.5]);
const maybe = (o: any, k: string, p: number, v: () => unknown) => { if (chance(p)) { const x = v(); if (x !== undefined) o[k] = x; } };
const flag = () => pick([true, true, false, null]);
const LINES = ['claude', 'codex', '  claude --x', '/usr/local/bin/claude -n a', 'A=1 B_2=x codex resume', '1A=2 claude', 'CLAUDE', 'claude/', 'opencode', '', '\tclaude', ' claude', '﻿claude', 'A= claude', 'A-B=1 claude', 'bash -c claude', '/codex', 'A=1', 'x/claude\ny', 'é=1 claude', ' claude', 'claude x'];
const card = () => {
  const c: any = { sessionId: pick(IDS), status: chance(0.85) ? pick(['idle', 'waiting']) : pick(['working', 'prompting', 'approval', 'input', 'ended', 'connecting', '']) };
  maybe(c, 'terminalId', 0.95, () => pick([...TERMS, null])); maybe(c, 'opsTerminalId', 0.3, () => pick([...TERMS, null]));
  for (const k of ['pinned', 'handsOff', 'isFloating', 'isFork', 'isSubagent', 'isExternal']) maybe(c, k, 0.07, flag);
  maybe(c, 'central', 0.05, () => pick([{ kind: 'global' }, null]));
  maybe(c, 'asleepAt', 0.08, () => pick([NOW, 0, 1])); maybe(c, 'backgroundTaskCount', 0.12, () => pick([0, 1, 3, null, -1]));
  maybe(c, 'pendingRequest', 0.07, () => pick([{ id: 'a' }, null])); maybe(c, 'teamRole', 0.1, () => pick(['member', 'leader', null]));
  maybe(c, 'startedAt', 0.9, ago); maybe(c, 'lastActivityAt', 0.9, ago);
  maybe(c, 'promptHistory', 0.8, () => Array.from({ length: int(4) }, () => (chance(0.1) ? pick([null, {}, { timestamp: null }]) : { text: 'p', timestamp: ago() ?? 0 })));
  maybe(c, 'startupCommand', 0.85, () => pick(chance(0.6) ? ['claude', 'codex'] : LINES));
  maybe(c, 'sshConfig', 0.6, () => { const s: any = {}; maybe(s, 'host', 0.7, () => pick(['localhost', 'localhost', '127.0.0.1', '::1', '', 'box', 'LOCALHOST', null])); maybe(s, 'command', 0.7, () => pick(LINES)); return pick([s, s, s, null]); });
  return c;
};
const around = () => ({ sleepable: TERMS.filter(() => chance(0.8)), output: Object.fromEntries(TERMS.filter(() => chance(0.5)).map((t) => [t, ago()]).filter(([, v]) => typeof v === 'number')), armed: IDS.filter(() => chance(0.15)) });
const ctx = (a: any, minutes: number, key: string) => ({ now: NOW, [key]: minutes, terminalSleepable: (t: string) => a.sleepable.includes(t), lastOutputAt: (t: string) => a.output[t], hasArmedQueue: (id: string) => a.armed.includes(id) });
// The history's conversations.
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5[1m]', '<synthetic>', '', 'gpt-5.2', 'claude-haiku-5-5', 'opus'];
const at = () => pick(['2026-10-20T01:02:03.000Z', '2026-10-20T01:02:04.000Z', '2026-10-21T00:00:00Z', 'junk', undefined]);
const PLACES = ['/p/one', '/p/two.x', '/p/three', 'rel/path', '', '/', '/p/é', '/p/one/sub'];
const record = (): string => {
  const t = at(), side = pick([undefined, undefined, undefined, false, true]);
  const r = pick<() => any>([
    () => ({ type: 'user', cwd: pick(PLACES), permissionMode: pick(['default', 'bypassPermissions', 'plan', 'acceptEdits', '', 'a b', 'x'.repeat(41), 'x'.repeat(40), 7, 'né']), timestamp: t, message: { role: 'user', content: pick(['hi', '"cwd":"/q"', 'a b', 'x y']) } }),
    () => ({ type: 'assistant', timestamp: t, isSidechain: side, message: pick<any>([{ model: pick(MODELS), content: [{ type: 'text', text: 'x'.repeat(int(40)) }] }, null, { model: 7 }, undefined]) }),
    () => ({ type: 'system', subtype: 'local_command', timestamp: t, isSidechain: side, content: pick(['<local-command-stdout>Set model to Opus 5.5</local-command-stdout>', '<local-command-stdout>Set effort level to high (this session only)</local-command-stdout>', '<local-command-stdout>Set model to claude-sonnet-5-5 and saved as your default for new sessions</local-command-stdout>', '<command-name>/model</command-name><command-args>opus</command-args>', '<local-command-stdout>Kept model as Opus 5.5</local-command-stdout>', '<local-command-stdout>Set effort level to ultracode: x</local-command-stdout>', 7]), ...(chance(0.7) ? { commandRun: pick<any>([{ command: 'model', args: pick(['', 'opus', 'sonnet', 'claude-haiku-5-5', 'opus[1m]', '; rm']) }, { command: 'effort', args: pick(['high', 'max', 'auto', 'ultracode', '', 'x']) }, { command: 'clear' }, null]) } : {}) }),
    () => ({ type: 'turn_context', timestamp: t, payload: pick<any>([{ model: pick(MODELS), effort: pick(['high', 'low', null, 'x', '']), cwd: pick(PLACES), approval_policy: pick(['never', 'never', 'never', 'on-request', undefined]), sandbox_policy: pick<any>([{ type: 'danger-full-access' }, { type: 'danger-full-access' }, { type: 'read-only' }, null, undefined]) }, null]) }),
    () => ({ type: 'session_meta', timestamp: t, payload: pick<any>([{ cwd: pick(PLACES) }, null, { cwd: 7 }]) }),
    () => ({ type: 'session_meta', cwd: pick([...PLACES, 7, null]), payload: { cwd: pick(PLACES) } }),
    () => ({ type: 'summary', summary: '"cwd":"/p/one" "permissionMode":"plan"' }),
    () => ({ type: 'user', message: { content: [{ type: 'text', text: '{"cwd":"/q"}' }], cwd: '/p/three' }, toolUseResult: { cwd: '/p/two.x', permissionMode: 'plan' } }),
  ])();
  let line = chance(0.15) ? JSON.stringify(r).replaceAll('":"', '": "') : JSON.stringify(r);
  const k = rnd();
  if (k < 0.03) line = ` ${line}`; else if (k < 0.06) line = line.slice(0, -3); else if (k < 0.08) line = `[${line}]`; else if (k < 0.1) line = `{"x":1} ${line}`; else if (k < 0.12) line = `null\r${line}`; else if (k < 0.14) line = `x ${line}`;
  return line;
};
const UUIDS = ['0a1b2c3d-0000-4000-8000-00000000000a', '0A1B2C3D-0000-4000-8000-00000000000A', '0a1b2c3d-0000-4000-8000-00000000000b', 'term-1-abc', '0a1b2c3d-0000-4000-8000-00000000000ab', 'x0a1b2c3d-0000-4000-8000-00000000000', ''];
const enc = (p: string) => pick([`-${p.replace(/^\//, '').replace(/\//g, '-')}`, p.replace(/^\//, '').replace(/\//g, '-'), `-${p.replace(/^\//, '').replace(/[/.]/g, '-')}`]);
const fresh = () => {
  rmSync(root, { recursive: true, force: true });
  const day = join(home, 'codex/sessions/2026/10/20'); rmSync(join(home, 'codex'), { recursive: true, force: true });
  if (chance(0.6)) { mkdirSync(day, { recursive: true }); for (const u of UUIDS.slice(0, 4).filter(() => chance(0.6))) { const f = join(day, `rollout-2026-10-20T00-00-00-${chance(0.3) ? u.toLowerCase() : u}.jsonl`); if (chance(0.05)) { mkdirSync(`${f}x`, { recursive: true }); continue; } writeFileSync(f, Array.from({ length: int(14) }, record).join('\n') + pick(['', '\n'])); } }
  if (chance(0.03)) return;
  mkdirSync(root, { recursive: true });
  for (let i = int(5); i > 0; i--) {
    const d = join(root, chance(0.75) ? enc(pick(PLACES)) || 'e' : pick(['zz', 'aa', '-B', 'é'])), f = join(d, `${pick(UUIDS.slice(0, 4))}.jsonl`);
    try { mkdirSync(d, { recursive: true }); if (chance(0.04)) mkdirSync(f); else writeFileSync(f, Array.from({ length: int(14) }, record).join(pick(['\n', '\n', '\n', '\r\n', '\n\n'])) + pick(['', '\n'])); } catch { /* taken */ }
  }
};
// A split pair (sessionStore.healSplitCard, with the matcher's own functions), then the sweep's prepare and mark.
const X = await import(join(repo, 'server/sessionMatcher.ts'));
const KEYS = [...new Set([...(/const CARD_IDENTITY_KEYS[^[]*\[([\s\S]*?)\]/.exec(readFileSync(join(repo, 'server/sessionMatcher.ts'), 'utf8'))![1].matchAll(/'(\w+)'/g))].map((m) => m[1]))];
if (KEYS.length < 8) throw new Error('the identity keys moved');
const CARD_IDS = ['term-1', 'term-2', 'pty-1', 'Term-1', 'real-a', 'real-b', 'real-c', 'term-'];
const pairCard = (sessionId: string) => { const c: any = { sessionId, status: pick(['idle', 'working', 'ended']), title: pick(['', 'T', 'U']) }; maybe(c, 'terminalId', 0.85, () => pick([...CARD_IDS.slice(0, 4), null, ''])); maybe(c, 'lastTerminalId', 0.4, () => pick([...CARD_IDS.slice(0, 4), null, ''])); maybe(c, 'isFork', 0.12, flag); maybe(c, 'parentSessionId', 0.12, () => pick(['real-c', null, ''])); maybe(c, 'startupCommand', 0.5, () => pick(['claude', 'codex', ''])); for (const k of KEYS) maybe(c, k, 0.25, () => /^(startupCommand|terminalId|lastTerminalId)$/.test(k) ? (k === 'startupCommand' ? pick(['', 'claude', 'codex -c']) : pick([...CARD_IDS.slice(0, 4), null, ''])) : pick(['x', 'y', null, false, 7, '', { a: 1 }])); if (!chance(0.1)) c.title = pick(['', 'T', 'U']); return c; };
const heal = (map: Map<string, any>, id: string) => { const c = map.get(id), twin = c && X.findSplitTwin(c, map); if (!twin) return id; const merged: any = X.foldSplitPair(c, twin, c.lastTerminalId ?? c.terminalId ?? twin.terminalId ?? null); map.delete(id); map.set(twin.sessionId, merged); delete merged.replacesId; return twin.sessionId; };
const num = () => pick(['1', '2', '3', '10', '20', '300', '1024', '-', 'x', '1.5', '', '0', '-1', '+3']);
const kinds: Record<string, Set<string>> = {};
const gens: Record<string, () => [unknown[], () => unknown]> = {
  sleep: () => { const c = card(), m = pick([0, 15, 30, 60, 240, 1440, 10080]), a = around(); return [[c, NOW, m, a], () => Z.sleepRefusal(c, ctx(a, m, 'idleMinutes'))]; },
  close: () => { const cs = Array.from({ length: 1 + int(4) }, card), m = pick([30, 60, 240, 1440]), a = around(), x = ctx(a, m, 'quietMinutes') as any; return [[cs, NOW, m, a], () => [cs.map((c) => C.closeRefusal(c, x)), C.listCloseSuggestions(cs, x)]]; },
  saved: () => { const t = pick(['', 'null', '[]', '7', '{"idleMinutes":x}', `{"idleMinutes":${pick([...QUIET, 0, 2880, 4320, 120, 1, -15, 15.5, '"15"', 'null', 'true', '1.5e1'])}}${pick(['', '\n', ' x'])}`]); return [[t], () => { writeFileSync(process.env.AASC_SESSION_SLEEP_FILE!, t); Z.__resetSleepSettingForTest(); return Z.getSleepIdleMinutes(); }]; },
  heal: () => {
    const all = Object.fromEntries(CARD_IDS.filter(() => chance(0.5)).map((k) => [k, pairCard(k)])), ids = Object.keys(all), id = pick(ids.length ? ids : ['none']), at = chance(0.5) ? NOW : 0;
    return [[all, id, at], () => {
      const map = new Map(Object.entries(structuredClone(all))), s = map.get(id);
      const sorted = () => [...map].map(([k, v]) => [k, v]);
      if (!at) { const real = heal(map, id); return [real === id ? null : real, ...sorted()]; }
      const key = s?.terminalId && s.terminalId !== s.sessionId && map.get(s.terminalId)?.sessionId === s.terminalId ? s.terminalId : s?.sessionId ?? id;
      const real = heal(map, key), c: any = map.get(real) ?? s;
      if (c) Object.assign(c, { asleepAt: at, status: 'ended', animationState: 'Idle', endedAt: at, pendingRequest: null });
      return [real, real === key ? null : key, ...sorted()];
    }];
  },
  sample: () => {
    const rows = Array.from({ length: int(14) }, () => chance(0.85) ? `${pick(['', '  '])}${1 + int(9)} ${int(9)}${pick([' ', '   ', '\t'])}${int(500)}${pick(['', ' ', ' extra', 'x'])}` : `${num()} ${num()} ${num()}`).join('\n');
    const shells = Object.fromEntries(TERMS.filter(() => chance(0.7)).map((t) => [t, 1 + int(11)])), cs = Array.from({ length: int(5) }, card), pid = int(9);
    return [[rows, pid, shells, cs, NOW], () => ({ ok: true, ...M.buildSample(M.parsePs(rows), pid, Object.entries(shells).map(([terminalId, p]) => ({ terminalId, pid: p })), cs, NOW) })];
  },
};
const out = (v: unknown) => JSON.stringify(v ?? null);
let bad = 0, checks = 0;
const run = (calls: [string, unknown[], string][]) => {
  const said = execFileSync(bin, { input: calls.map(([op, a]) => JSON.stringify([op, ...a])).join('\n') + '\n', maxBuffer: 1 << 30 }).toString().split('\n');
  calls.forEach(([op, a, w], i) => {
    checks++; (kinds[op] ??= new Set()).add(w.slice(0, 300));
    if (said[i] !== w && bad++ < 8) console.log(`DIFFER ${op} ${JSON.stringify(a).slice(0, 900)}\n  node ${w.slice(0, 500)}\n  rust ${said[i]?.slice(0, 500)}`);
  });
};
const calls: [string, unknown[], string][] = [];
for (let i = 0; i < N; i++) { const op = pick(Object.keys(gens)), [a, f] = gens[op](); calls.push([op, JSON.parse(JSON.stringify(a)), out(f())]); }
run(calls);
for (let i = 0; i < Math.ceil(N / 40); i++) {
  fresh();
  const some: [string, unknown[], string][] = [];
  for (let k = 0; k < 4; k++) {
    const id = pick(UUIDS.slice(0, chance(0.8) ? 3 : 7)), project = pick(PLACES), title = pick([null, 'T', 'a "b"']);
    const plan = await H.planHistoryResume(id, project, { codex: join(home, 'codex') });
    const w = plan && { sshCommand: plan.command, sshConfig: { command: plan.command }, ...(plan.permissionMode === undefined ? {} : { permissionMode: plan.permissionMode }), ...(title === null ? {} : { title }), ...(plan.model === undefined ? {} : { model: plan.model }), ...(plan.effortLevel === undefined ? {} : { effortLevel: plan.effortLevel }), dir: plan.workingDir ?? null };
    some.push(['history', [id, project, home, title], out(w)]);
  }
  run(some);
}
for (const [op, seen] of Object.entries(kinds)) if (seen.size < 4) { bad++; console.log(`${op}: only ${[...seen].join(' ')}`); }
const whys = new Set([...(kinds.sleep ?? [])]);
for (const w of ['off', 'asleep', 'busy', 'no-terminal', 'pinned', 'central', 'hands-off', 'floating', 'background-shells', 'asking', 'not-resumable', 'remote', 'recent', 'queue-armed']) if (!whys.has(JSON.stringify(w))) { bad++; console.log(`never refused: ${w}`); }
if (!whys.has('null')) { bad++; console.log('nothing ever sleeps'); }
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match (${Object.entries(kinds).map(([k, v]) => `${k} ${v.size}`).join(', ')})`);
process.exit(bad ? 1 : 0);
