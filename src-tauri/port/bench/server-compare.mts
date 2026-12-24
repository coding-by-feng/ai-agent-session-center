// Seeded comparison of liteplus-server's queue_codec and session_trim with the live TypeScript.
// Run from the repo root: npx tsx src-tauri/port/bench/server-compare.mts <compare binary> [seed] [count]
import { execFileSync } from 'node:child_process';
import * as q from '../../../server/sessionQueueCodec.js';
import * as t from '../../../server/sessionTrim.js';
import * as ring from '../../../server/ptyRing.js';
import { checkTerminalCapacity } from '../../../server/terminalCapacity.js';
import { followSessionAlias } from '../../../server/sessionAliasResolver.js';
let seed = Number(process.argv[3] ?? 7);
const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
const pick = <T,>(a: T[]): T => a[rnd(a.length)];
const s = () => Array.from({ length: rnd(4) }, () => pick(['a', '😀', '\ud83d', '\ude00', '\u{10FFFD}n5', '\u{10FFFD}abcd', '\n', '"', 'é', '\0'])).join('');
const n = () => pick([0, -1, 1, 2, 7, 1.5, 1e21, 1764000000000, 1764000000001, -3.5, 9007199254740992]);
// Object literals from JSON.parse so `__proto__` is an own key; no backslash keys (V8 bug, see json-fuzz.mjs).
const key = () => pick(['id', 'position', 'a', 'b', '1', '0', '__proto__', '$undefined', '$num', '\ud800', '\u{10FFFD}n5', 'command']);
const val = (d = 0): any => [() => null, () => rnd(2) === 1, n, s, s, () => Array.from({ length: rnd(3) }, () => val(d + 1)), () => obj(d)][rnd(d > 2 ? 5 : 7)]();
const obj = (d = 0): any => Object.fromEntries(Array.from({ length: rnd(5) }, () => [key(), val(d + 1)]));
const items = () => Array.from({ length: rnd(4) }, () => (rnd(3) ? obj() : val()));
const stored = () => pick([() => JSON.stringify(items()), () => JSON.stringify(val()), () => JSON.stringify(items()).slice(0, rnd(20)), () => pick(['', 'null', '{}', '[1e400,-0]', '[01]', '﻿[]'])])();
const long = (max: number) => s() + 'x'.repeat(Math.max(0, max + pick([-9, -1, 0, 1, 2, 9, -max]))) + s();
const und = (v: unknown) => (v === undefined ? null : v);
const gen: Array<() => [any[], unknown]> = [
  () => { const i = items(), a = val(); return [['encode', i, a], q.encodeQueue(i, a)]; },
  () => { const r = { session_id: s(), items: stored(), automation: rnd(2) ? stored() : null, updated_at: n() }; return [['decode', r.session_id, r.items, r.automation, r.updated_at], q.decodeQueueRow(r)]; },
  () => { const p = rnd(4) ? n() : null, w = n(); return [['version', p, w], q.nextQueueVersion(p, w)]; },
  () => { const a = rnd(4) ? n() : null, b = rnd(4) ? n() : null; return [['stale', a, b], q.isStaleQueueWrite(a, b)]; },
  () => { const i = items(), id = s(), x = s(), w = n(), im = Array.from({ length: rnd(3) }, () => [s(), s()]); return [['append', i, id, x, w, im], q.appendPausedItem(i, id, x, w, im.map(([name, dataUrl]) => ({ name, dataUrl })))]; },
  () => { const x = long(20), m = rnd(30); return [['truncate', x, m], t.truncateText(x, m)]; },
  () => { const x = long(2000); return [['current', x], t.trimCurrentPrompt(x)]; },
  () => { const tool = pick(['Bash', 'Read', 'Task', 'mcp__x']), o = rnd(8) ? obj() : { command: long(1000) }, sum = s(); return [['detail', tool, o, sum], und(t.toolInputDetail(tool, o, sum))]; },
  () => {
    const before = Array.from({ length: rnd(54) }, () => pick([0, 10, 16000, 15999, 9000, 4000]));
    const added = pick([0, 5, 15999, 16000]);
    const history = before.map((l) => ({ text: 'x'.repeat(l), timestamp: 0 }));
    t.pushPrompt(history, { text: 'x'.repeat(added), timestamp: 1 });
    return [['drop', [...before, added]], before.length + 1 - history.length];
  },
  () => {
    const cap = pick([1, 2, 7, 64, 65536, 65537, 100000, 131072, 200000]);
    const around = () => Math.max(0, pick([0, 1, 3, 10, cap - 1, cap, cap + 1, cap * 2, Math.floor(cap / 3), 65535, 65536]));
    const ops = Array.from({ length: rnd(7) }, () => [rnd(9) === 0, Math.min(around(), 300000)] as const);
    const r = ring.createRing(cap), state: number[] = [];
    ops.forEach(([reset, len], at) => {
      const bytes = Buffer.from(Uint8Array.from({ length: len }, (_, i) => (i * 31 + at * 7 + Math.floor(i / 251)) % 256));
      if (reset) ring.ringReset(r, bytes); else ring.ringWrite(r, bytes);
      let h = 2166136261; for (const b of ring.ringSnapshot(r)) h = Math.imul(h ^ b, 16777619) >>> 0;
      state.push(ring.ringLength(r), h);
    });
    return [['ring', cap, ops], state];
  },
  () => {
    const ops = Array.from({ length: pick([0, 5, 97, 100, 101, 180, 229, 230, 231]) }, () => rnd(9) < pick([1, 5, 8]));
    const ws = rnd(4), wo = rnd(3), v = checkTerminalCapacity(ops.map((isOps) => ({ isOps })), { sessions: ws, ops: wo });
    return [['capacity', ops, ws, wo], v.ok ? true : v.error];
  },
  () => {
    const ids = ['', 'a', 'b', 'c', 'd', 'e'], live = ids.filter(() => rnd(5) === 0);
    const map: Record<string, string> = Object.fromEntries(ids.filter(() => rnd(4)).map((id) => [id, pick(ids)]));
    const id = pick(ids);
    return [['alias', id, live, map], followSessionAlias(id, (x) => live.includes(x), (x) => map[x])];
  },
];
const hex = (x: string) => Buffer.from(x, 'utf16le').swap16().toString('hex');
const N = Number(process.argv[4] ?? 45000);
const cases = Array.from({ length: N }, (_, i) => gen[i % gen.length]());
const out = execFileSync(process.argv[2], { input: cases.map(([a]) => `${hex(JSON.stringify(a))}\n`).join(''), maxBuffer: 2 ** 30 }).toString().split('\n');
const bad: Record<string, number> = {}, interesting: Record<string, number> = {};
let shown = 0;
cases.forEach(([a, want], i) => {
  if (want !== null) interesting[a[0]] = (interesting[a[0]] ?? 0) + 1;
  if (hex(JSON.stringify(want)) === out[i]) return;
  bad[a[0]] = (bad[a[0]] ?? 0) + 1;
  if (shown++ < 5) process.stdout.write(`DIFF ${JSON.stringify(a).slice(0, 300)}\n node ${JSON.stringify(want).slice(0, 300)}\n rust ${Buffer.from(out[i] ?? '', 'hex').swap16().toString('utf16le').slice(0, 300)}\n`);
});
process.stdout.write(`${N} cases, non-null results ${JSON.stringify(interesting)}, differ ${JSON.stringify(bad)}\n`);
process.exit(shown ? 1 : 0);
