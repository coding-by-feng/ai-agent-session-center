// The setter routes' refusals for a body their schema won't take: zod 4 with the schemas of apiRouter.ts and
// alertLevelRouter.ts (copied below; the run stops if the sources no longer hold them) against
// server/src/session_edits.rs body_refusal, on random bodies (missing, arrays, wrong types, long and empty strings,
// unicode counted in UTF-16 units, id lists of every size and kind).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const [bin, cases, seed, root] = process.argv.slice(2);
const SOURCES: [string, string[]][] = [
  ['server/apiRouter.ts', [
    'const titleSchema = z.object({\n  title: z.string().max(500),\n});',
    'const remarkSchema = z.object({\n  remark: z.string().max(200),\n});',
    'const pinnedOrderSchema = z.object({\n  sessionIds: z.array(z.string().min(1).max(200)).min(1).max(500),\n});',
    'const pinnedSchema = z.object({\n  pinned: z.boolean(),\n});',
    'const accentColorSchema = z.object({\n  color: z.string().min(1).max(50),\n});',
    'const characterModelSchema = z.object({\n  model: z.string().min(1).max(50),\n});',
    'const killSessionSchema = z.object({\n  confirm: z.literal(true),',
    '  expectTerminalId: z.string().min(1).max(200).optional(),\n});',
    "const msg = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');",
  ]],
  ['server/alertLevelRouter.ts', [
    'const levelBodySchema = z.object({ level: z.enum(ALERT_LEVELS).nullable() });',
    'const mutedBodySchema = z.object({ muted: z.boolean() });',
    'const alertedBodySchema = z.object({ alerted: z.boolean() });',
    "badBody(res, `level must be one of ${ALERT_LEVELS.join(', ')}, or null`);",
    "badBody(res, 'muted must be true or false');",
    "badBody(res, 'alerted must be true or false');",
  ]],
];
for (const [file, parts] of SOURCES) {
  const text = readFileSync(`${root}/${file}`, 'utf8');
  for (const p of parts) if (!text.includes(p)) { console.log(`${file} no longer holds: ${p}`); process.exit(1); }
}
const { ALERT_LEVELS } = await import(`${root}/src/lib/attention.ts`);
const schemas: Record<string, z.ZodType> = {
  title: z.object({ title: z.string().max(500) }),
  remark: z.object({ remark: z.string().max(200) }),
  'pinned-order': z.object({ sessionIds: z.array(z.string().min(1).max(200)).min(1).max(500) }),
  pinned: z.object({ pinned: z.boolean() }),
  'accent-color': z.object({ color: z.string().min(1).max(50) }),
  'character-model': z.object({ model: z.string().min(1).max(50) }),
  kill: z.object({ confirm: z.literal(true), expectTerminalId: z.string().min(1).max(200).optional() }),
};
const alerts: Record<string, [z.ZodType, string]> = {
  'alert-level': [z.object({ level: z.enum(ALERT_LEVELS).nullable() }), `level must be one of ${ALERT_LEVELS.join(', ')}, or null`],
  muted: [z.object({ muted: z.boolean() }), 'muted must be true or false'],
  alerted: [z.object({ alerted: z.boolean() }), 'alerted must be true or false'],
};
function node(action: string, body: unknown): unknown {
  if (alerts[action]) { const [s, m] = alerts[action]; return s.safeParse(body).success ? null : [400, { ok: false, error: m }]; }
  const schema = schemas[action];
  if (!schema) return null;
  const r = schema.safeParse(body);
  return r.success ? null : [400, { success: false, error: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }];
}

let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const KEYS = ['confirm', 'expectTerminalId', 'title', 'remark', 'color', 'model', 'pinned', 'sessionIds', 'level', 'muted', 'alerted', 'length'];
const str = (): string => pick(['', 'a', '😀', 'é', 'x'.repeat(pick([1, 49, 50, 51, 199, 200, 201, 499, 500, 501])), '😀'.repeat(pick([25, 26, 100, 101, 250, 251]))]);
function value(): unknown {
  switch (rnd(9)) {
    case 0: return str();
    case 1: return pick([true, false]);
    case 2: return pick([0, 1, 3.5, -1]);
    case 3: return null;
    case 4: return { length: pick([0, 2, 600]) };
    case 5: return Array.from({ length: pick([0, 1, 2, 3, 501]) }, () => (rnd(4) ? str() : pick([1, null, true, ['a']])));
    case 6: return rnd(2) ? pick(ALERT_LEVELS) : true;
    case 7: return 'x'.repeat(pick([0, 501, 600]));
    default: return {};
  }
}
function body(): unknown {
  if (rnd(10) === 0) return pick([undefined, [], ['a'], [{ title: 'x' }]]);
  const o: Record<string, unknown> = {};
  for (const k of KEYS) if (rnd(3) === 0) o[k] = value();
  return o;
}
const ACTIONS = [...Object.keys(schemas), ...Object.keys(alerts), 'ai-popup'];
const lines: string[] = [];
const want: string[] = [];
const seen = new Set<string>();
for (let i = 0; i < Number(cases); i++) {
  const action = pick(ACTIONS);
  // Bias toward the field the action reads.
  let b = body();
  const own: Record<string, string> = { title: 'title', remark: 'remark', 'accent-color': 'color', 'character-model': 'model', pinned: 'pinned', kill: 'confirm', 'pinned-order': 'sessionIds', 'alert-level': 'level', muted: 'muted', alerted: 'alerted' };
  if (own[action] && b && typeof b === 'object' && !Array.isArray(b) && rnd(2)) (b as Record<string, unknown>)[own[action]] = value();
  lines.push(JSON.stringify(b === undefined ? [action] : [action, b]));
  const w = node(action, b);
  want.push(JSON.stringify(w));
  seen.add(`${action}:${w === null ? 'ok' : 'refused'}`);
}
const run = spawnSync(bin, { input: lines.join('\n') + '\n', maxBuffer: 1 << 30 });
const got = run.stdout.toString().trimEnd().split('\n');
let bad = 0;
for (let i = 0; i < want.length; i++) {
  if (got[i] !== want[i]) {
    if (bad++ < 5) console.log(`DIFFER ${lines[i].slice(0, 300)}\n node ${want[i].slice(0, 400)}\n rust ${got[i]?.slice(0, 400)}`);
  }
}
const missing = ACTIONS.filter((a) => a !== 'ai-popup').flatMap((a) => [`${a}:ok`, `${a}:refused`]).filter((k) => !seen.has(k));
if (missing.length) { console.log(`never reached: ${missing.join(', ')}`); bad++; }
console.log(bad ? `${bad} of ${want.length} DIFFER` : `${want.length} match (${seen.size} outcomes reached)`);
process.exit(bad ? 1 : 0);
