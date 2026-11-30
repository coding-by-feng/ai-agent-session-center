// Seeded comparison of liteplus-server's transcript_interrupt and iso_date with the TypeScript.
// Run from the repo root with TZ=UTC: npx tsx src-tauri/port/bench/transcript-compare.mts <compare binary> [seed] [count]
import { execFileSync } from 'node:child_process';
import { turnWasInterrupted, stoppedTurn } from '../../../server/transcriptInterrupt.js';
let seed = Number(process.argv[3] ?? 7);
const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
const pick = <T,>(a: T[]): T => a[rnd(a.length)];
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const iso = () => {
  const d = `${pick(['2026', '1970', '0000', '+002026', '-000001', '9999', '2024'])}-${pad(pick([1, 2, 12, 13, 0]))}-${pad(pick([1, 28, 29, 30, 31, 0]))}`;
  const t = `${pick(['T', 't', ' '])}${pad(pick([0, 9, 23, 24, 25]))}:${pad(pick([0, 30, 59, 60]))}${pick(['', `:${pad(pick([0, 1, 59, 60]))}`, `:${pad(rnd(60))}.${pick(['1', '12', '123', '1234', '999999', ''])}`])}`;
  return pick([d, d.slice(0, 7), d.slice(0, 4), d + t + pick(['Z', 'z', '+13:00', '-05:30', '+0130', '+24:00', '+00:60', '-23:59', '']), d + t + 'Z', d + t + 'Z', d + 'Z', d + t + 'ZZ']);
};
const base = Date.parse('2026-11-30T03:00:00.000Z');
const stamp = () => pick([() => new Date(base + rnd(1000)).toISOString(), () => new Date(base + rnd(1000)).toISOString(), iso, () => pick([null, 5, '', 'x'])])();
const ids = ['p1', 'p2', ''];
const text = () => pick(['[Request interrupted by user]', '[Request interrupted by user for tool use]', ' [Request interrupted by user]\n', 'hello', '[request interrupted by user]']);
const content = () => pick([() => text(), () => [{ type: 'text', text: text() }], () => [{ type: 'text', text: text() }, { type: 'text', text: 'x' }],
  () => Array.from({ length: 1 + rnd(2) }, () => ({ type: 'tool_result', is_error: rnd(2) === 0, tool_use_id: pick(['t1', 't2', '', 5]) })), () => [null], () => 7, () => [{ type: 'image' }]])();
const flag = () => pick([undefined, undefined, true, false, 'true']);
const entry = () => pick([
  () => ({ type: pick(['user', 'user', 'assistant', 'system']), isMeta: flag(), isSidechain: flag(), promptId: pick([...ids, undefined, 3]), timestamp: stamp(),
    interruptedMessageId: pick([undefined, undefined, 'm1', 'm2', '']), interruptedByShutdown: flag(), message: pick([{ id: pick(['m1', 'm2']), content: content() }, null, 'x', [1]]) }),
  () => ({ type: 'event_msg', payload: pick([{ type: pick(['turn_aborted', 'task_started', 'task_complete', 'token_count']), reason: pick(['interrupted', 'replaced']), turn_id: pick(['t9', '', 4]) }, null]) }),
]);
const line = () => pick([() => JSON.stringify(entry()()), () => JSON.stringify(entry()()), () => JSON.stringify(entry()()), () => pick(['', '  ', '{"type":"user"', '[]', '5', 'null', '"x"']), () => ` ${JSON.stringify(entry()())} `])();
// ISO text V8's ISO parser takes; anything else Node accepts comes from its legacy parser (not ported).
const strictIso = (d: string) => {
  const m = /^([+-]\d{6}|\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?([Zz]|[+-]\d{2}:?\d{2})?)?$/.exec(d);
  if (!m || (m[1] === '-000000')) return false;
  const [y, mo, da] = [Number(m[1]), Number(m[2] ?? 1), Number(m[3] ?? 1)];
  const dim = new Date(Date.UTC(2000, mo, 0)).getUTCDate() - (mo === 2 && !((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 1 : 0);
  return mo >= 1 && mo <= 12 && da >= 1 && da <= dim;
};
const legacyOnly = (text: string) => !strictIso(text) && Number.isFinite(Date.parse(text));
// Turn-shaped transcripts: a typed prompt, assistant calls, declined tool results, then a marker
// 299/300/301 ms after the prompt, so the typed-prompt and declined-call rules are exercised.
const at = (ms: number) => new Date(base + ms).toISOString();
const scenario = () => {
  const turn = pick(['p1', 'p2']), other = turn === 'p1' ? 'p2' : 'p1', t0 = pick([0, 5000]);
  const lines: object[] = [];
  if (rnd(3) === 0) lines.push({ type: 'user', promptId: other, timestamp: at(0), message: { content: 'earlier' } });
  if (rnd(2)) lines.push({ type: 'user', promptId: pick([turn, turn, other]), timestamp: at(t0), message: { content: pick(['go', [{ type: 'text', text: 'go' }]]) } });
  for (let k = rnd(3); k > 0; k--) {
    lines.push({ type: 'assistant', isSidechain: rnd(5) === 0 ? true : undefined, message: { id: pick(['m1', 'm2']), content: [] } });
    lines.push({ type: 'user', promptId: pick([turn, turn, turn, other]), isSidechain: rnd(6) === 0 ? true : undefined,
      message: { content: Array.from({ length: 1 + rnd(2) }, () => pick([{ type: 'tool_result', is_error: rnd(3) > 0, tool_use_id: pick(['t1', 't2', 't3']) }, { type: 'text', text: 'x' }])) } });
  }
  if (rnd(2)) lines.push({ type: 'user', promptId: pick([turn, turn, other]), message: { content: [{ type: 'tool_result', is_error: true, tool_use_id: 't4' }] } });
  lines.push({ type: 'user', promptId: pick([turn, turn, turn, undefined]), timestamp: at(t0 + pick([0, 299, 300, 301, 2000])),
    interruptedMessageId: pick([undefined, undefined, 'm1', 'm2']), message: { content: pick(['[Request interrupted by user]', [{ type: 'text', text: '[Request interrupted by user for tool use]' }]]) } });
  return lines.map((l) => JSON.stringify(l));
};
const hex = (x: string) => Buffer.from(x, 'utf16le').swap16().toString('hex');
const N = Number(process.argv[4] ?? 30000);
const cases = Array.from({ length: N }, (_, i) => {
  if (i % 3 === 2) { const d = iso(); const v = Date.parse(d); return [['date', d], Number.isFinite(v) ? v : null] as const; }
  const lines = rnd(2) ? scenario() : Array.from({ length: 1 + rnd(8) }, line);
  if (i % 3 === 0) { const p = pick([...ids, null]); return [['interrupted', lines, p], turnWasInterrupted(lines, p)] as const; }
  return [['stopped', lines], stoppedTurn(lines)] as const;
});
const out = execFileSync(process.argv[2], { input: cases.map(([a]) => `${hex(JSON.stringify(a))}\n`).join(''), maxBuffer: 2 ** 30 }).toString().split('\n');
let legacy = 0;
const bad: Record<string, number> = {}, hits: Record<string, number> = {};
let shown = 0;
cases.forEach(([a, want], i) => {
  if (want !== null && want !== false) hits[a[0]] = (hits[a[0]] ?? 0) + 1;
  if (hex(JSON.stringify(want)) === out[i]) return;
  // A date only Node's legacy parser reads, or a transcript whose stamps hold one, is a known difference.
  const stamps = a[0] === 'date' ? [a[1]] : (a[1] as string[]).flatMap((l) => l.match(/"timestamp":"[^"]*"/g) ?? []).map((m) => m.slice(13, -1));
  if (stamps.some(legacyOnly)) { legacy++; return; }
  bad[a[0]] = (bad[a[0]] ?? 0) + 1;
  if (shown++ < 6) process.stdout.write(`DIFF ${JSON.stringify(a).slice(0, 600)}\n node ${JSON.stringify(want)}\n rust ${Buffer.from(out[i] ?? '', 'hex').swap16().toString('utf16le')}\n`);
});
process.stdout.write(`${N} cases, non-null/true ${JSON.stringify(hits)}, differ ${JSON.stringify(bad)}, legacy-date only ${legacy}\n`);
process.exit(shown ? 1 : 0);
