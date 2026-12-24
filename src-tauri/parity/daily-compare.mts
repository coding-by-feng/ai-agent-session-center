// src/lib/dailyReview.ts against liteplus-server's daily_review (examples/daily_replay), on generated
// cases: grouping and sorting (accents, CJK, case, punctuation: localeCompare), whitespace and bare
// commands, long prompts (clip, the model input's cut), days and clocks around daylight-saving
// changes. Run once per TZ: `TZ=Pacific/Auckland tsx daily-compare.mts <bin> [cases]`.
import { execFileSync } from 'node:child_process';
import * as d from '../../src/lib/dailyReview.ts';
const [bin, countArg] = process.argv.slice(2);
let seed = 7;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
const NAMES = ['agent-manager', 'Agent-Manager', 'zeta', 'Éclair', 'eclair', 'ångström', '中文项目', '_tools', '10x', '9lives', 'a b', 'B', 'b', '', 'ß', 'Ä', 'z'];
const ROOMS = ['Cloud', 'cloud', 'Front', 'Ünder', '房间', 'No room', '', 'x'];
const TEXTS = ['fix the bug', '  /clear ', '/model', '$skill', '/review now', '\t\n', '', 'line one\nline two\t\ttabs', '中文提示 很长', 'é'.repeat(5000), 'word '.repeat(400), '/x:y.z-w', 'ok nbsp sep', '  padded  '];
const DAYS = ['2026-11-30', '2026-03-29', '2026-10-25', '2026-03-08', '2026-11-01', '2026-04-05', '2026-09-27', '2024-02-29', '2025-02-29', '0099-01-01', '1900-01-01', '2026-13-01', '2026-1-01', 'x', ''];
const cases: { fn: string; args: unknown[] }[] = [];
const N = Number(countArg ?? 600);
for (let i = 0; i < N; i++) {
  const day = pick(DAYS.slice(0, 9));
  const base = d.dayBounds(day)?.from ?? 0;
  const sessions = Array.from({ length: 1 + Math.floor(rnd() * 6) }, (_, k) => `s${i}_${k}`);
  // Every 7th day is mid-sized with long prompts: its model input fits only at 200/120/80/50 characters a prompt.
  const long = i % 7 === 3;
  const size = long ? 60 + Math.floor(rnd() * 300) : Math.floor(rnd() * (i % 50 === 0 ? 400 : 30));
  const rows = Array.from({ length: size }, (_, k) => {
    const sid = pick(sessions);
    const p = pick([...NAMES, null]);
    return {
      id: Math.floor(rnd() * 50), session_id: sid, text: long ? `task ${k} `.repeat(60) : rnd() < 0.05 ? null : pick(TEXTS) + (rnd() < 0.5 ? ` ${k}` : ''),
      timestamp: base + Math.floor(rnd() * 26 * 3600_000) - 3600_000,
      project_name: p, project_path: rnd() < 0.3 ? null : pick(['/work/a', '/work/b/', '/work/中', '/', '/work/a//', `/w/${p ?? 'n'}`]),
      session_title: pick(['', '  ', 'Title', null, 'Ünder way', '中文']),
    };
  });
  const rooms = Object.fromEntries(sessions.filter(() => rnd() < 0.6).map((s) => [s, pick(ROOMS)]));
  cases.push({ fn: 'build', args: [day, rows, rooms] });
}
for (const day of DAYS) for (const fn of ['bounds', 'isDay', 'label']) cases.push({ fn, args: [day] });
for (const day of DAYS) for (const delta of [-400, -1, 0, 1, 31, 365, 10000]) cases.push({ fn: 'shiftDay', args: [day, delta] });
for (let i = 0; i < 400; i++) cases.push({ fn: 'localDayKey', args: [1_790_000_000_000 + Math.floor(rnd() * 3e10)] });
for (const t of TEXTS) cases.push({ fn: 'bare', args: [t] });
const RAW = ['Here is the summary:\n• a\n- b\n* c\n1. d\n2) e', '• one', 'Summary:', '1. first:\n2. second', ' \n\n  x  \n', 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj', '- ' + 'y'.repeat(400), '12x. not a marker', '•no space', '3)tight'];
for (const r of RAW) cases.push({ fn: 'clean', args: [r] });
const node = (c: { fn: string; args: any[] }): unknown => {
  const [a, b, rooms] = c.args;
  switch (c.fn) {
    case 'build': { const review = d.buildDailyReview(a, b, (id) => rooms[id] ?? null); return { review: d.clipDailyText(review), input: d.dailySummaryInput(review) }; }
    case 'bounds': { const x = d.dayBounds(a); return x ? [x.from, x.to] : null; }
    case 'isDay': return d.isDayKey(a);
    case 'localDayKey': return d.localDayKey(a);
    case 'shiftDay': return d.shiftDay(a, b);
    case 'label': return d.formatDayLabel(a);
    case 'clean': return d.cleanDailySummary(a);
    case 'bare': return d.isBareCommand(a);
  }
};
const want = cases.map((c) => JSON.stringify(node(c)));
const got = execFileSync(bin, { input: cases.map((c) => JSON.stringify(c)).join('\n') + '\n', maxBuffer: 2 ** 30 }).toString().trim().split('\n');
let bad = 0;
want.forEach((w, i) => {
  if (w === got[i]) return;
  if (bad++ < 2) {
    const k = [...w].findIndex((ch, j) => ch !== got[i]?.[j]);
    console.log(`DIFFER ${cases[i].fn} ${JSON.stringify(cases[i].args).slice(0, 80)}\n  at ${k}: node …${w.slice(Math.max(0, k - 80), k + 80)}\n          rust …${got[i]?.slice(Math.max(0, k - 80), k + 80)}`);
  }
});
const builds = cases.filter((c) => c.fn === 'build').length;
// How many inputs needed each shortening step (the step is the longest prompt line's length).
const steps = new Map<string, number>();
cases.forEach((c, i) => { if (c.fn !== 'build') return; const input = JSON.parse(want[i]).input as string; const k = input.includes('was left out') ? 'cut' : String(Math.max(0, ...input.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.length - 8))); steps.set(k, (steps.get(k) ?? 0) + 1); });
console.log(`TZ=${process.env.TZ ?? '(system)'}: ${want.length - bad}/${want.length} match (${builds} builds; longest prompt line: ${[...steps].sort().map(([k, v]) => `${k}×${v}`).join(' ')})`);
process.exit(bad ? 1 : 0);
