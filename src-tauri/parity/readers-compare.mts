// The screen readers: Node's inputBoxCapture, promptSuggestionCapture, btwCapture and interruptionDetector against Rust's.
import { spawnSync } from 'node:child_process';

const [bin, cases, seed, root] = process.argv.slice(2);
const B: any = await import(`${root}/server/inputBoxCapture.ts`);
const P: any = await import(`${root}/server/promptSuggestionCapture.ts`);
const T: any = await import(`${root}/server/btwCapture.ts`);
const I: any = await import(`${root}/server/interruptionDetector.ts`);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const many = <T,>(n: number, f: () => T): T[] => Array.from({ length: n }, f);

const word = (): string => pick(['fix', 'the', 'queue', 'x'.repeat(1 + rnd(24)), '你好', '，', '한', '😀', 'é', '[Image #5]', '[Image #12 (3 KB)]', '[Pasted text #1 +3 lines]', '[Pasted text #12 +40 lines]', '[Pasted text #123]', '[Image #x]', 'a b', '/btw', '❯', '>', '─', 'ﾊ', '　', 'Try "', 'Press up to ', 'ſ', ' ', '﻿']);
const prose = (): string => many(rnd(7), word).join(pick([' ', ' ', '  ', '']));
const rule = (): string => pick(['─'.repeat(20), '─'.repeat(10), '─'.repeat(9), ' ' + '─'.repeat(12) + '  ', '───── Phonedesk ─', ' name ─', '── ─', '──── a b ─ ', '─ x ─', '  ─', ' ' + '─'.repeat(10), '─'.repeat(10) + 'x', '───── x ─']);
type Cell = [string, boolean];
const cells = (text: string, dim: boolean, width: number): Cell[] => {
  const out: Cell[] = [];
  for (const ch of text) { out.push([ch, dim]); if (/[　-鿿＀-￯가-힯]/u.test(ch) && rnd(5)) out.push(['', dim]); }
  while (out.length < width) out.push([' ', false]);
  return rnd(12) ? out.slice(0, width) : out;
};
const row = (width: number): Cell[] => pick<() => Cell[]>([
  () => cells(rule(), rnd(4) === 0, width), () => cells(rule(), false, width),
  () => cells(`${pick(['❯', '>', ' ❯'])}${pick([' ', '', ' '])}${prose()}`, rnd(3) === 0, width),
  () => cells(`  ${prose()}`, rnd(3) === 0, width),
  () => [...cells('❯ ', rnd(2) === 0, 2), ...cells(prose(), true, width - 2)],
  () => [...cells(prose(), false, rnd(width)), ...cells(prose(), true, width)].slice(0, width) as Cell[],
  () => cells('', false, width),
  () => cells('  ⏸ manual mode on', true, width),
])();
const screen = (): Cell[][] => {
  const width = rnd(8) ? pick([12, 20, 24, 40]) : pick([96, 100, 120]);
  const rows = many(rnd(5), () => row(width));
  if (rnd(4)) {
    rows.push(cells(rule(), false, width));
    if (width > 90 && rnd(2)) {
      // A long dim suggestion over five rows, ending anywhere near the 500-character cap.
      const dim = rnd(4) > 0;
      rows.push([...cells('❯ ', false, 2), ...cells('d'.repeat(width - 2), dim, width - 2)]);
      for (let k = 0; k < 3; k++) rows.push(cells(`  ${'d'.repeat(width - 4)}`, dim, width));
      rows.push(cells(`  ${'d'.repeat(rnd(width - 4))}`, dim, width));
    } else rows.push([...cells('❯ ', rnd(3) === 0, 2), ...cells(prose(), rnd(2) === 0, width - 2)]);
    for (let k = width > 90 ? 0 : pick([0, 0, 1, 2, 5, 7, 58, 59, 60, 61]); k > 0; k--) rows.push(cells(`  ${prose()}`, rnd(5) === 0, width));
    rows.push(cells(pick(['─'.repeat(20), rule()]), false, width));
    rows.push(...many(pick([0, 1, 2, 5, 6, 6, 7]), () => cells(pick(['', '  ⏸ manual', ' hint ', ' hint ', '  ⏸ manual', '❯ 1. Yes']), true, width)));
  } else rows.push(...many(rnd(6), () => row(width)));
  return rows;
};
const footer = (): string => pick(['↑/↓ to scroll · c to copy · f to fork · Esc to close', 'c to copy f to fork', 'c to copyX f to fork', 'c to copy f to fork', 'c to copy · f to forks', 'f to fork c to copy', ' c to copy é f to forké', 'xc to copy - if to fork']);
const btwLines = (): string[] => many(rnd(16), () => pick<() => string>([
  footer, () => `${pick(['', ' ', '  ', ' '])}/btw ${prose()}`, () => '/btw', () => `/btw  ${pick(['x', ' ', ' ', 'why?  '])}`, prose,
  () => `${' '.repeat(rnd(6))}${pick(['⏺ ', '●', '• ', '✻  ', '', '◻◻ '])}${prose()}${pick(['', '  ', ' '])}`, () => '', () => '   ', () => ' ', () => `\t  ${prose()}`, () => `${pick(['', '⏺ '])}${'w'.repeat(pick([8100, 8190, 8191, 8192, 8193, 8300]))}`,
])());
const fault = (): string => pick(["You've hit your 5-hour limit · resets 1:30pm", 'You’ve hit your usage limit.', 'You have hit your weekly  limit', "● You've hit your a b limit", "You've hit your a b c limit", "  ⎿  You've hit your session limit", "You've hit your limits", "You've hit your limitſ", "You've hit your limité", 'YOU HAVE HIT YOUR ſession-K limit', 'Claude AI usage limit reached|123', 'claude uſage limit reached', 'x Claude usage limit reached', '1234567 Claude usage limit reached', 'rate limited', 'rate-limit', 'RATE_LIMITING', 'ratelimit', 'rate  limit', 'prorate limit', 'rate limits', 'Too Many Requests', 'API Error: 429', 'api error 429', 'API Error:4290', 'API Error: 529 {"type"', 'API Error: 5001', 'API error500', 'overloaded', 'overloaded_error', 'éoverloaded', 'Internal Server Error', 'service unavailable.', 'ConnectIon error', 'connection refused', 'fetch failed', 'socket hang up', 'econnreset', 'EAI_AGAIN', 'eai_again_', 'Network error', 'ſervice unavailable', 'connection reſet']);
const noise = (): string => pick(['\n', '\r\n', '\r', '\n\n', '\x1b[31m', '\x1b[0m', '\x1b[2K', '\x1b]0;t\x07', '\x1b]0;t\x1b\\', '\x1b', '\x1b[', '\x1b(B', ' ', '·', '─', '⎿ ', 'the agent said ', 'x'.repeat(rnd(300)), 'y'.repeat(pick([1, 190, 200, 512, 700])), `${'p'.repeat(pick([184, 185, 186, 187]))} API Error: 500`, `${'\x1b[0m'.repeat(pick([30, 50, 60, 70, 100, 120]))}API Error: 503 ${'q'.repeat(rnd(40))}`, rnd(30) ? 'z' : 'w\n'.repeat(4500), '你', ' ', ' ']);
const output = (): string => many(rnd(7), () => (rnd(3) ? noise() : fault())).join('');
const cut = (text: string): string[] => { const out: string[] = []; const chars = [...text]; while (chars.length) out.push(chars.splice(0, 1 + rnd(40 + chars.length)).join('')); return out; };
let clock = 1e12;
const later = (): number => (clock += pick([0, 1, 100, 600, 699, 700, 1999, 2000, 2500, 4999, 5000, 5001, 8000, 9999, 10000, 10001, 59000, 59500, 59999, 60000]));

const roots = ['/tmp/claude-terminal-files-501', '/Users/me/.aasc (1)/queue-images', '/tmp/claude-queue-images'];
const path = (): string => rnd(4) === 0 ? `${pick(roots)}/${pick(['a', 'b c', 'x.y'])}${pick(['.webp', '.WEBP', '.gif', '.jpeg', '.jpg', '.png'])}` : `${pick([...roots, '/tmp/other', '/TMP/Claude-Queue-Images'])}${pick(['/', '/', '\\', ''])}${pick(['a', 'b c', 'é', 'x.y', '.', 'a.png.b', "q'", ''])}${pick(['.png', '.PNG', '.jpeg', '.jpg', '.jpe', '.gif', '.webp', '.pdf', '.png.', '.pngx', '.png_', '.png-', '.png你', '.jpg.gif', '\n.png'])}`;
const typedData = (): string => many(1 + rnd(3), () => pick<() => string>([() => `${path()}${pick([' ', '', "'", '"', '\x1b'])}`, () => word(), () => '\r', () => '\x1b\r', () => `\x1b[200~${word()}${pick(['\r', ''])}${path()}\x1b[201~`, () => '\x1b[200~ab\rc', () => '\x1b[201~', () => 'f'.repeat(pick([10, 5000, 16384])), () => '\x7f', () => '\x03', () => '\x1b[A'])()).join(pick(['', ' ']));

const dimChunk = (): string => pick(['\x1b[2m', '\x1b[2;38;5;241mx', '\x1b[0;2m', '\x1b[22m', '\x1b[38;5;2m', '\x1b[;2m', '\x1b[2;m', '\x1b[2 m', '\x1b[12m', 'text', '', '\x1b[02m', '\x1b[2K']);
const mouse = (): string => many(rnd(4), () => pick(['\x1b[<0;1;2M', '\x1b[<64;10;20m', '\x1b[M abc', '\x1b[M a', '\x1b[M\n\r\x1b', '\x1b[<0;1M', 'x', '\x1b[M你好吗', '\x1b[M😀x'])).join('');

/** Node's answer with its timers and clock ours. */
const timers: Array<{ wait: number; run: () => void }> = [];
const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout, now: Date.now };
const faked = <T,>(f: () => T): T => {
  (globalThis as any).setTimeout = (run: () => void, wait: number) => { timers.push({ wait, run }); return timers.length; };
  (globalThis as any).clearTimeout = () => {};
  try { return f(); } finally { Object.assign(globalThis, { setTimeout: real.set, clearTimeout: real.clear }); Date.now = real.now; }
};
const deps = { snapshot: () => null, onAnswer() {}, onSuggestion() {} };
const asCells = (rows: Cell[][]): any => rows.map((r) => r.map(([ch, dim]) => ({ ch, dim })));
type Event = [string, string, number];
const kinds: Record<string, () => [any[], unknown]> = {
  btw: () => { const l = btwLines(); const r = T.parseBtwScreen(l); return [[l], r && [r.question, r.answer, r.question.slice(0, T.BTW_QUESTION_CAP), r.answer.slice(0, T.BTW_ANSWER_CAP)]]; },
  box: () => { const r = screen(); const b = B.parseInputBox(asCells(r)); return [[r], b && [b.text, b.rows, B.clearKeysFor(b.rows), /\[Pasted text #\d+[^\]]*\]/.test(b.text), b.text.replace(/(?: ?\[Image #\d+[^\]]*\])+ ?/g, ' ').trim()]]; },
  suggestion: () => { const r = screen(); return [[r], P.parseSuggestionScreen(asCells(r))]; },
  fault: () => {
    I.resetFaultStates();
    const text = output() + pick(['', output()]);
    const ev: Event[] = [...cut(text), ...(rnd(3) ? [] : cut(text))].map((c) => ['', c, later()]);
    return [[ev], ev.map(([, c, at]) => { const f = I.scanChunk('t', c, at); return f && [f.kind, f.line]; })];
  },
  typing: () => { const d = mouse(); return [[d], P.isTypingInput(d)]; },
  with: () => {
    const q = (): string => pick(['why', 'how', 'why ']);
    const a = (): string => pick(['x'.repeat(70), 'x'.repeat(64), 'x'.repeat(63) + 'y', 'x'.repeat(64) + 'z', '', 'no', 'not', '你'.repeat(64)]);
    const l = many(rnd(8), () => ({ question: q(), answer: a(), at: rnd(99) }));
    const [question, answer] = [q(), a()];
    return [[l, question, answer, 5], T.withBtwAnswer(l, { question, answer, at: 5 })];
  },
  typed: () => {
    B.forgetTerminalWrites(); B.forgetTypedInput();
    const ev: Event[] = many(1 + rnd(5), () => [pick(['sent', 'typed', 'typed', 'typed', 'forget']), typedData(), later()]);
    return [[ev, roots], ev.map(([what, d, at]) => { what === 'sent' ? B.noteTerminalWrite('t', d, at) : what === 'forget' ? B.forgetTypedInput('t') : B.noteTypedInput('t', d); return [B.isSendPending('t', at), B.typedImagePaths('t', roots)]; })];
  },
  btwseq: () => faked(() => {
    T.resetBtwStates(); timers.length = 0;
    const ev: Event[] = []; const out: unknown[] = [];
    for (const piece of cut(many(1 + rnd(4), () => (rnd(2) ? footer() : noise())).join(''))) {
      const at = later(); const before = timers.length;
      ev.push(['note', piece, at]); T.noteBtwChunk('t', piece, deps, at);
      out.push(timers.length > before ? timers[timers.length - 1].wait : null);
      if (timers.length > before && rnd(2)) { const t = later(); Date.now = () => t; ev.push(['look', '', t]); out.push(null); timers[timers.length - 1].run(); }
    }
    return [[ev], out];
  }),
  sugseq: () => faked(() => {
    P.resetSuggestionStates(); timers.length = 0;
    const ev: Event[] = many(1 + rnd(8), () => [pick(['arm', 'note', 'note', 'note', 'disarm']), dimChunk(), later()]);
    return [[ev], ev.map(([what, d, at]) => { const before = timers.length; what === 'arm' ? P.armSuggestionWatch('t', deps, at) : what === 'disarm' ? P.disarmSuggestion('t') : P.noteSuggestionChunk('t', d, deps, at); return timers.length > before; })];
  }),
};
const names = Object.keys(kinds);
const asked: string[] = []; const wants: string[] = []; const full: Record<string, number> = {};
for (let i = 0; i < Number(cases); i++) {
  const kind = names[i % names.length];
  const [args, want] = kinds[kind]();
  asked.push(JSON.stringify([kind, ...args])); wants.push(JSON.stringify(want ?? null));
  if (want && JSON.stringify(want) !== 'false' && /[^[\]nul,fase]/.test(JSON.stringify(want))) full[kind] = (full[kind] ?? 0) + 1;
}
const run = spawnSync(bin, { input: asked.join('\n') + '\n', maxBuffer: 2 ** 31 - 1, encoding: 'utf8' });
if (run.status !== 0) console.log(String(run.stderr).slice(0, 900), String(run.error ?? ''));
const lines = run.stdout.split('\n');
let bad = 0;
wants.forEach((want, i) => { if (want !== lines[i] && bad++ < 6) console.log(`DIFFER ${asked[i].slice(0, 1200)}\n node ${want.slice(0, 400)}\n rust ${lines[i]?.slice(0, 400)}`); });
console.log(bad ? `${bad} of ${wants.length} DIFFER` : `${wants.length} match (answers: ${JSON.stringify(full)})`);
process.exit(bad ? 1 : 0);
