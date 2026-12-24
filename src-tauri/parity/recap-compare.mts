// Random cards and answers: Node's recapInput, cleanRecap and RECAP_INSTRUCTION against server/src/recap.rs.
import { spawnSync } from 'node:child_process';
import { RECAP_INSTRUCTION, cleanRecap, recapInput } from '../../src/lib/sessionRecap.js';

const [bin, cases = '20000', seed = '1'] = process.argv.slice(2);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(list: readonly T[]): T => list[rnd(list.length)];
const bit = (): string => pick(['a', 'word ', ' ', '  ', '\n', '\r\n', '\t', ' ', '﻿', '\u0085', ' ', '标题', '😀', '• ', '* ', '- ', '-', '1. ', '12)', '3 .', '١.', '<', '<b>', '"', '​', '…']);
const text = (): string => Array.from({ length: rnd(8) }, bit).join('') + (rnd(long) ? '' : pick(['x', '字', '😀', 'ab ']).repeat(heavy ? pick([299, 300, 301, 500, 900]) : pick([29, 30, 59, 60, 61, 79, 80, 81, 119, 120, 121, 149, 150, 151, 239, 240, 241, 299, 300, 301, 400, 799, 800, 801, 1200])));
let long = 4, heavy = false;
const stamp = (): unknown => pick<() => unknown>([() => 1780000000000 + rnd(40000000) * 1000, () => rnd(2 ** 31) * 800, () => 1796000000000.5, () => 0, () => -5, () => null, () => undefined, () => 1])();
const entry = (): unknown => pick<() => unknown>([...Array<() => unknown>(12).fill(() => ({ text: text(), timestamp: stamp() })), () => ({ timestamp: 5 }), () => null, () => ({ text: 5 }), () => 'x'])();
const list = (max: number): unknown => pick<() => unknown>([...Array<() => unknown>(9).fill(() => Array.from({ length: heavy ? 18 + rnd(20) : rnd(max) }, entry)), () => undefined, () => null, () => ({})])();
const inputs = Array.from({ length: Number(cases) }, () => { long = pick([1, 1, 4]); heavy = rnd(3) === 0; return JSON.parse(JSON.stringify({
  card: { title: pick([undefined, '', text(), text()]), projectName: pick([undefined, '', text(), text()]), status: rnd(40) ? pick(['idle', 'working', 'ended']) : pick(['s', '😀']).repeat(pick([2000, 3900, 3999, 4000, 7900, 8000, 9000])), promptHistory: list(pick([2, 5, 30, 40])), responseLog: list(6) },
  raw: Array.from({ length: rnd(9) }, () => pick(['', '', '', '.', ')', '. ', '1.', '12) ']) + bit() + text()).join('\n'),
})); });
const run = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n'), maxBuffer: 1 << 30, encoding: 'utf8', env: process.env });
const lines = run.stdout.split('\n').filter(Boolean);
let same = 0, shown = 0, none = 0, capped = 0;
inputs.forEach((i, n) => {
  const got = recapInput(i.card);
  const want = JSON.stringify([got?.text ?? null, got?.promptAt ?? null, cleanRecap(i.raw), RECAP_INSTRUCTION]);
  if (!got) none++; else if (got.text.length > 7000) capped++;
  if (want === lines[n]) same++;
  else if (shown++ < 3) console.log(`${JSON.stringify(i).slice(0, 700)}\n node ${want.slice(0, 700)}\n rust ${lines[n]?.slice(0, 700)}`);
});
console.log(`${same}/${inputs.length} cases match (${none} with nothing typed, ${capped} near the cap)`);
process.exit(same === inputs.length ? 0 : 1);
