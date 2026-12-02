// Random terminal output: Node's headlessScreen (@xterm/headless) against server/src/vt, cell by cell.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [bin, cases, seed, root, ...files] = process.argv.slice(2);
const H: any = await import(`${root}/server/headlessScreen.ts`);
console.error = () => {}; console.warn = () => {}; console.log = (...a) => process.stdout.write(a.join(' ') + '\n'); // xterm logs every bad byte
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const num = (): string => pick(['', '', '0', '1', '2', '3', '5', '8', '9', '40', '300', rnd(60) ? '77' : '4294967296']);
const CSI = '@ABCDEFGHIJKLMPSTXZ`abcdefghlmnpqrstu';
const text = (): string => pick(['a', 'hello world', 'x'.repeat(1 + rnd(30)), '你好', '，', '😀', 'é', 'é', '́', '‍', '👩‍👩‍👧', '─', '❯ ', ' ', ' ', '\u{20000}', '\u{20000}́', '̀́', '\u{e0100}', 'ᅠ', '！', '〈', '﻿', '\u0085', '\u0084', '\u0088', '\u009b2J', '\u0090', '\u009d', '\u009c', '~q`x{', 'ｶﾞ', '\u{10ffff}', '힣']);
const sgr = (): string => `\x1b[${Array.from({ length: 1 + rnd(4) }, () => pick(['0', '1', '2', '22', '7', '39', '', '38;5;2', '48;5;22', '38;2;2;2;2', '38:2::1:2:3', '38:5:2', '58;5;2', '4:3', '38', '48;2', '38;5', '38;3;2', '48:2', '90', '2:2', '38;2;0;2', '38;0;5;2', ':2', '22:1'])).join(';')}m`;
const csi = (): string => `\x1b[${pick(['', '', '', '', '', '?', '>', '!', '='])}${Array.from({ length: rnd(4) }, num).join(pick([';', ';', ';', ':']))}${pick(['', '', '', '', '', ' ', '"', '$', "'", '!', ' "'])}${pick([...CSI])}`;
const modes = (): string => `\x1b[?${pick(['1', '2', '6', '7', '25', '45', '47', '1047', '1048', '1049', '2004', '2026', '1049;6', '7;45'])}${pick(['h', 'l'])}`;
const codes = (): string => pick<() => string>([
  () => pick(['\r\n', '\n', '\r', '\b', '\t', '\b\b', '\x0b', '\x0c', '\x07', '\x0e', '\x0f', '\x7f', '\0', '\x18', '\x1a', '\x1b']),
  () => `\x1b${pick(['7', '8', 'D', 'E', 'H', 'M', '=', '>', 'c', 'n', 'o', '|', '}', '~', '#8', '%@', '%G', '\\', 'Z', 'N', '#3', '((', '(!0'])}`,
  () => `\x1b${pick([...'()*+-./'])}${pick([...'0AB4C5RQKYE6ZH7=X1'])}`,
  () => `\x1b[${1 + rnd(12)};${1 + rnd(40)}H`,
  () => `\x1b[${1 + rnd(6)};${rnd(12)}r`,
  () => pick(['\x1b[J', '\x1b[1J', '\x1b[2J', '\x1b[3J', '\x1b[K', '\x1b[1K', '\x1b[2K', '\x1b[?J', '\x1b[?1J', '\x1b[?2K', '\x1b[4h', '\x1b[4l', '\x1b[20h', '\x1b[20l', '\x1b[1"q', '\x1b[0"q', '\x1b[2"q', '\x1b[!p', '\x1b[0g', '\x1b[3g', '\x1b[3b', '\x1b[70b', '\x1b[b']),
  modes, csi, csi, sgr, sgr,
  () => `\x1b]${pick(['0;title', '8;;http://x', '8;id=1;http://x', '8;;', '4;1;?', '133;A', 'x', ''])}${pick(['\x07', '\x1b\\', '\x18', '', '\u009c', '\x1b[2mq'])}`,
  () => `\x1b${pick(['P', 'X', '^', '_'])}${pick(['$qm', '1;2q', 'abc', '', 'é', '+q', '\x0a'])}${pick(['\x1b\\', '\x18', '\x07', ''])}`,
  () => '\x1b[' + Array.from({ length: 30 + rnd(8) }, () => pick(['1', '2', '38', '5', '', '1:2'])).join(';') + pick(['m', 'H']),
])();
const broken = (): Buffer => Buffer.from(Array.from({ length: 1 + rnd(5) }, () => pick([0xe2, 0x80, 0x94, 0xf0, 0x9f, 0x98, 0xc2, 0xc0, 0xc1, 0xed, 0xa0, 0xbf, 0xff, 0xf8, 0xf4, 0x90, 0x41, 0x1b, 0x9b, 0xef, 0xbb])));
const screens: Array<{ bytes: Buffer; cols: number; rows: number }> = [];
for (const file of files) { const bytes = readFileSync(file); for (const [cols, rows] of [[80, 24], [120, 40], [37, 9]]) screens.push({ bytes, cols, rows }); }
for (let i = 0; i < Number(cases); i++) {
  const parts: Buffer[] = [];
  const odd = rnd(3);
  for (let n = rnd(60); n > 0; n--) parts.push(rnd(40) === 0 ? broken() : Buffer.from(rnd(3) < (odd === 0 ? 1 : 2) ? text() : codes()));
  let bytes = Buffer.concat(parts);
  // A character, or a run, over xterm's 131,072-byte piece boundary.
  if (i % 400 === 0 && bytes.length) { const pad = Buffer.alloc(131072 - 1 - rnd(6), pick(['a', '\x00', 'ab\r\n', '你'])); bytes = Buffer.concat([pad, rnd(2) ? broken() : Buffer.from(pick(['—', '你', '😀', 'à', '́'])), bytes]); }
  screens.push({ bytes, cols: pick([2, 3, 5, 8, 20, 21, 40, 80]), rows: pick([1, 2, 3, 5, 10, 24]) });
}
const run = spawnSync(bin, { input: screens.map((s) => JSON.stringify([s.bytes.toString('hex'), s.cols, s.rows])).join('\n') + '\n', maxBuffer: 2 ** 31 - 1, encoding: 'utf8' });
if (run.status !== 0) console.log(String(run.stderr).slice(0, 900), String(run.error ?? ''));
const lines = run.stdout.split('\n');
let bad = 0, dim = 0, skipped = 0;
for (let i = 0; i < screens.length; i++) {
  const s = screens[i];
  // Past these counts Node never answers, or runs out of memory.
  if (/4294967296[0-9;:]*[LMSTbIZ]/.test(s.bytes.toString('latin1'))) { skipped++; continue; }
  const text = await H.renderScreen(s);
  const cells = (await H.renderScreenCells(s)).map((row: any[]) => row.map((c) => `${c.ch}${c.dim ? '\x01' : '\x02'}`).join(''));
  if (cells.some((c: string) => c.includes('\x01'))) dim++;
  const want = JSON.stringify([text, cells]);
  if (want !== lines[i] && bad++ < 4) {
    const got = JSON.parse(lines[i] || '[[],[]]');
    const row = text.findIndex((t: string, y: number) => t !== got[0][y] || cells[y] !== got[1][y]);
    console.log(`DIFFER ${i} ${s.cols}x${s.rows} row ${row}: ${JSON.stringify(s.bytes.toString('latin1')).slice(0, 1500)}\n node ${JSON.stringify(cells[row])?.slice(0, 300)}\n rust ${JSON.stringify(got[1][row])?.slice(0, 300)}`);
  }
}
console.log(bad ? `${bad} of ${screens.length} DIFFER` : `${screens.length - skipped} match (${dim} with dim text, ${skipped} past what Node can do)`);
process.exit(bad ? 1 : 0);
