// Seeded comparison of liteplus-jsjson with Node's JSON. Usage: node json-fuzz.mjs <roundtrip binary> [seed] [count]
import { execFileSync } from 'node:child_process';
let seed = Number(process.argv[3] ?? 7);
const rnd = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
const pick = (a) => a[rnd(a.length)];
const chunk = ['a', '\\n', '\\u0000', '\\ud83d', '\\ude00', '\ud83d', '\ude00', '😀', '\u{10FFFD}abcd', '\u{10FFFD}n5', '\\\\', '\\"', '\\/', 'é', '\u2028', '\x7f', '__proto__', '$num', '\u0085'];
const str = () => `"${pick([() => Array.from({ length: rnd(4) }, () => pick(chunk)).join(''), () => pick(['0', '1', '10', '01', '-1', '4294967294', '4294967295', '4294967296', '1e3', '__proto__', 'constructor', '$undefined'])])()}"`;
// V8 bug (Node 26.5, Electron 34): once an object with a key holding a backslash ("\\") was parsed, a
// later key written with an escape ("\n", "\"") can come back as that key. Node can't judge those, so
// keys with a backslash are left out here; jsjson/tests/json.rs pins them.
const key = () => { const k = str(); return k.includes('\\\\') ? '"k"' : k; };
const f = new DataView(new ArrayBuffer(8));
const num = () => pick([
  () => { f.setUint32(0, seed); rnd(2); f.setUint32(4, seed); const n = f.getFloat64(0); return Number.isFinite(n) ? String(n) : '1e999'; },
  () => `${pick(['', '-'])}${rnd(1000)}${pick(['', '.5', '.0', `.${rnd(1e9)}`])}${pick(['', `e${rnd(330)}`, `E-${rnd(330)}`, 'e+2'])}`,
  () => pick(['0', '-0', '-0.0', '1e400', '9007199254740993', '12345678901234567890', '5e-324', '2e-324', '1.7976931348623157e308', '0.000001', '0.0000001', '1e21', '999999999999999900000']),
])();
const ws = () => pick(['', '', '', ' ', '\n', '\t', '\r']);
const val = (d) => { const k = rnd(d > 3 ? 4 : 7); return ws() + (k === 0 ? pick(['null', 'true', 'false']) : k < 3 ? num() : k === 3 ? str() : k < 5 ? `[${Array.from({ length: rnd(4) }, () => val(d + 1)).join(',')}]` : `{${Array.from({ length: rnd(5) }, () => `${ws()}${key()}${ws()}:${val(d + 1)}`).join(',')}}`) + ws(); };
const junk = [...'[]{}",:\\01.e+-x \0', '\ufeff', '\u00a0', '\v', '\ud800', '\\u12', '\\x', '\n'];
const mutate = (t) => { const i = rnd(t.length + 1); return t.slice(0, i) + (rnd(2) ? pick(junk) : '') + t.slice(i + rnd(2)); };
const hex = (s) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16).padStart(4, '0')).join('');
const texts = Array.from({ length: Number(process.argv[4] ?? 200_000) }, () => { const t = val(0); return rnd(3) ? t : mutate(t); });
const out = execFileSync(process.argv[2], { input: texts.map((t) => `${hex(t)}\n`).join(''), maxBuffer: 2 ** 30 }).toString().split('\n');
const show = (h) => (h === '!' ? '(refused)' : JSON.stringify((h.match(/.{4}/g) ?? []).map((x) => String.fromCharCode(parseInt(x, 16))).join('')));
const report = (t, want, got) => {
  let at = 0; while (at < want.length && want[at] === got[at]) at++;
  const from = Math.max(0, Math.floor(at / 4) - 20) * 4;
  process.stdout.write(`DIFF ${JSON.stringify(t.slice(0, 160))}\n  node …${show(want.slice(from, from + 200))}\n  rust …${show(got.slice(from, from + 200))}\n`);
};
let bad = 0, refused = 0;
texts.forEach((t, i) => {
  let want; try { want = hex(JSON.stringify(JSON.parse(t))); } catch { want = '!'; refused++; }
  if (want !== out[i] && bad++ < 8) report(t, want, out[i] ?? '');
});
process.stdout.write(`${texts.length} texts, ${refused} refused by Node, ${bad} differ\n`);
process.exit(bad ? 1 : 0);
