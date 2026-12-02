// The queue's writes, the record of what it sent and the saved prompts: runs of random requests through the TypeScript
// routes (cut out of apiRouter.ts, run on a stand-in for the database) and the Rust port.
// Args: replay binary, cases, seed, repo, scratch folder.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const [bin, count, seed0, repo] = process.argv.slice(2), N = Number(count);
const { z } = await import(join(repo, 'node_modules/zod/index.js'));
const { transformSync } = await import(join(repo, 'node_modules/esbuild/lib/main.js'));
const codec = await import(join(repo, 'server/sessionQueueCodec.ts'));
const sentMod = await import(join(repo, 'server/queueSent.ts')), snipMod = await import(join(repo, 'server/promptSnippets.ts'));
const src = readFileSync(join(repo, 'server/apiRouter.ts'), 'utf8');
const cut = (from: string, to: string) => { const a = src.indexOf(from), b = src.indexOf(to, a); if (a < 0 || b < 0) throw new Error('not found: ' + from); return src.slice(a, b); };
const code = transformSync([
  cut('const MAX_QUEUE_PAYLOAD_BYTES', '\n\n'), cut('function validateBody', '\n// ----'), cut("const sessionQueueSchema", '\n\n'),
  cut("router.put('/sessions/:id/queue',", '\n/**'), cut('const SHARED_IMAGE_DATA_URL', '\n/**\n * Add one'),
  cut("router.post('/sessions/:id/queue/items'", '\n// Opened on first use'),
].join('\n').replaceAll("await import('./wsManager.js')", 'ws'), { loader: 'ts' }).code;
type Handler = (req: any, res: any) => unknown;
const routes: Record<string, Handler> = {};
let rows = new Map<string, any>(), told: any = null;
const db = {
  getSessionQueue: (id: string) => codec.decodeQueueRow(rows.get(id)),
  upsertSessionQueue: (id: string, items: any[], automation: any) => {
    const updatedAt = codec.nextQueueVersion(rows.get(id)?.updated_at, Date.now());
    rows.set(id, { session_id: id, ...codec.encodeQueue(items, automation), updated_at: updatedAt });
    return { sessionId: id, items, automation: automation ?? null, updatedAt };
  },
};
const router = { put: (p: string, h: Handler) => { routes['put' + p] = h; }, post: (p: string, h: Handler) => { routes['post' + p] = h; } };
new Function('z', 'router', 'db', 'str', 'recordQueuePut', 'WS_TYPES', 'isStaleQueueWrite', 'appendPausedItem', 'ws', code)(
  z, router, db, String, () => {}, { QUEUE_UPDATE: 'queue_update' }, codec.isStaleQueueWrite, codec.appendPausedItem, { broadcast: (m: any) => { told = m; } });
let renamed = false;
const resolve = (id: string) => (renamed ? id.replace(/1+$/, '') : id);
const wsCode = transformSync('(snapshot) => {' + cut('    const seen = new Set<string>();', '    const cleaned = ') + ' return JSON.stringify({ ...snapshot, sessions: deduped }, null, 2); }', { loader: 'ts' }).code;
const saved: (snapshot: any) => string = (0, eval)(wsCode);
let sentStore: any, snipStore: any, sentRouter: any, snipRouter: any;
const fresh = () => {
  rows = new Map(); renamed = false; sentStore = sentMod.memoryQueueSentStore(); snipStore = snipMod.memorySnippetStore();
  // A database's text has no half characters.
  const add = sentStore.add; sentStore = { ...sentStore, add: (r: any) => add({ ...r, text: r.text.toWellFormed() }) };
  // Its fields in the order the database's rows have.
  const list = snipStore.list; snipStore = { ...snipStore, list: () => list().map(({ id, ...r }: any) => ({ id, ...r })) };
  sentRouter = sentMod.createQueueSentRouter({ store: () => sentStore, resolveSessionId: resolve, now: () => Date.now(), broadcast: (m: any) => { told = { type: 'queue_sent', ...m }; } });
  snipRouter = snipMod.createPromptSnippetRouter({ store: () => snipStore, now: () => Date.now(), broadcast: (l: any) => { told = { type: 'snippets_update', ...l }; } });
};
const of = (r: any, method: string, path: string): Handler => r.stack.find((l: any) => l.route?.path === path && l.route.methods[method]).route.stack[0].handle;
const call = async (s: any) => {
  Date.now = () => s.now;
  if (s.op === 'row') { rows.set(s.id, { session_id: s.id, items: s.items, automation: null, updated_at: s.now }); return [0, null, null]; }
  if (s.op === 'rename_card') { renamed = true; return [0, null, null]; }
  if (s.op === 'workspace') { const b = s.body; if (!b || !b.version || !Array.isArray(b.sessions)) return [400, null, null]; try { return [200, saved(b), null]; } catch { return [500, null, null]; } }
  const handler: Handler = ({
    put: () => routes['put/sessions/:id/queue'], append: () => routes['post/sessions/:id/queue/items'],
    sent: () => of(sentRouter, 'get', '/sessions/:id/queue/sent'), add_sent: () => of(sentRouter, 'post', '/sessions/:id/queue/sent'),
    list: () => of(snipRouter, 'get', '/snippets'), add: () => of(snipRouter, 'post', '/snippets'), rename: () => of(snipRouter, 'patch', '/snippets/:id'),
    use: () => of(snipRouter, 'post', '/snippets/:id/use'), remove: () => of(snipRouter, 'delete', '/snippets/:id'), import: () => of(snipRouter, 'post', '/snippets/import'),
  } as any)[s.op]();
  let status = 200, body: any = null; told = null;
  const res: any = { status: (n: number) => { status = n; return res; }, json: (b: any) => { body = JSON.parse(JSON.stringify(b)); } };
  await handler({ params: { id: s.id }, body: s.body }, res);
  return [status, body, told && JSON.parse(JSON.stringify(told))];
};
let seed = Number(seed0);
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (n: number) => Math.floor(rnd() * n), pick = <T,>(a: readonly T[]): T => a[int(a.length)], chance = (p: number) => rnd() < p;
const T = ['a', 'fix it', '  two   words\n\there ', '', ' ', ' ', '﻿', 'é😀', 'x'.repeat(79) + ' y', 'x'.repeat(80), 'x'.repeat(81), 'x'.repeat(79) + '😀', 'line\r\nline', '\u0085a', '\u0000', '__proto__', '<b>"q"</b>\\'];
const JUNK: any[] = [null, true, 0, -1, 1.5, '', 'x', [], {}, [1], { length: 5 }, { length: 70_000 }, { length: 1e9 }, { a: 1 }];
const NUMS = [0, 1, -1, 0.5, -1.5, 2 ** 53 - 1, 2 ** 53, 1e300, -1e300, 1_900_000_000_000, 1_000_000, 1_000_001, 5];
let now = 1_900_000_000_000;
const any = () => (chance(0.5) ? pick(JUNK) : chance(0.5) ? pick(NUMS) : pick(T));
const some = (o: any) => { for (const k of Object.keys(o)) if (chance(0.06)) { if (chance(0.5)) delete o[k]; else o[k] = any(); } return chance(0.03) ? pick(JUNK) : chance(0.01) ? undefined : o; };
const maybe = <T,>(p: number, f: () => T): T | undefined => (chance(p) ? f() : undefined);
const drop = (o: any) => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
const item = () => (chance(0.1) ? any() : drop({ id: maybe(0.9, () => pick([1, 5, now, now + 3, NaN, 'x', 2.5, -4])), text: pick(T), position: maybe(0.8, () => pick([0, 1, 7, -3, 'x', 1e9])), disabled: maybe(0.2, () => true) }));
const image = () => some({ name: pick([...T, 'a/b\\c', '/', '\u0001\u007f', 'x'.repeat(120), 'x'.repeat(121)]), dataUrl: chance(0.8) ? pick(['data:image/png;base64,', 'data:image/jpeg;base64,', 'data:image/webp;base64,', 'data:image/gif;base64,']) + pick(['AA==', 'A', 'A=', 'A+/9']) : pick(['data:image/svg;base64,AA', 'data:image/png;base64,', 'data:image/png;base64,=', 'data:image/png;base64,A===', 'data:image/png;base64,A\n', 'data:image/png;base64,A=A', 'data:image/pngx;base64,A', ' data:image/png;base64,A', 'DATA:image/png;base64,A', 'data:image/png;base64,é']) });
let big = 0;
const step = (known: number[]): any => {
  const id = pick(['s', 's', 't', 't1', 't11', 'é']); now += pick([0, 0, 1, 1, 50, -2]);
  const raw = chance(0.85) ? String(1 + int(4)) : pick(['0', '-1', '1.5', 'x', '', ' 1', '1e0', '0x2', '0b1', '1.0', '9007199254740992', '1e400', '+1', '01', '1_0']);
  const s = pick<() => any>([
    () => ({ op: 'put', id, body: some(drop({ items: Array.from({ length: int(4) }, item), automation: maybe(0.4, () => pick([null, {}, { paused: true, b: [1] }])), originClientId: maybe(0.4, () => pick([null, 'w:1', 'x'.repeat(200), 'x'.repeat(201)])), baseUpdatedAt: maybe(0.6, () => (chance(0.8) && known.length ? pick(known.slice(-2)) : pick([null, ...NUMS]))), extra: maybe(0.1, () => 1) })) }),
    () => ({ op: 'append', id, body: some(drop({ text: maybe(0.8, () => pick(T)), images: maybe(0.4, () => Array.from({ length: pick([0, 1, 1, 2, 10, 11]) }, image)) })) }),
    () => ({ op: 'add_sent', id, body: some(drop({ text: pick(T), sentAt: maybe(0.5, () => pick(NUMS)) })) }), () => ({ op: 'sent', id }),
    () => ({ op: 'list', id: '' }), () => ({ op: 'add', id: '', body: some(drop({ text: pick(T), label: maybe(0.5, () => pick([...T, 'x'.repeat(120), 'x'.repeat(121), ' ' + 'x'.repeat(120)])) })) }),
    () => ({ op: 'rename', id: raw, body: some({ label: pick([...T, 'x'.repeat(121)]) }) }), () => ({ op: 'use', id: raw }), () => ({ op: 'remove', id: raw }),
    () => ({ op: 'import', id: '', body: some({ snippets: Array.from({ length: pick([0, 1, 3, 3]) }, () => some(drop({ text: pick(T) + pick(['', '1', '2']), label: maybe(0.5, () => pick(T)), useCount: maybe(0.5, () => (chance(0.8) ? int(9) : pick(NUMS))), lastUsedAt: maybe(0.5, () => (chance(0.8) ? pick([null, now]) : pick(NUMS))), createdAt: maybe(0.5, () => (chance(0.8) ? now - int(3) : pick(NUMS))) }))) }) }),
    () => (chance(0.1) ? { op: 'rename_card', id: '' } : { op: 'workspace', id: '', body: some({ version: pick([1, 1, 1, 0, '', '2', null, true]), sessions: Array.from({ length: int(6) }, () => (chance(0.1) ? any() : drop({ title: maybe(0.8, () => pick(['a', 'a', 'b', '', null, 1, ['a'], ['a', 'b'], 'a,b', [null], {}])), originalSessionId: maybe(0.4, () => pick(['o', 'p', 22, '22'])), startupCommand: maybe(0.3, () => pick(['c', 'o', '', null])), sshConfig: maybe(0.6, () => (chance(0.1) ? any() : drop({ host: maybe(0.5, () => pick(['h', 'a', ''])), port: maybe(0.5, () => pick([22, '22', 0, 23, null])), username: maybe(0.4, () => pick(['u', 'h'])), workingDir: maybe(0.4, () => pick(['w', 'u'])), command: maybe(0.4, () => pick(['c', 'w'])) }))) }))), rooms: [1, {}, []] }) }),
    () => (chance(0.2) ? { op: 'row', id, items: pick(['{', '{}', '[1]', 'null', '[]']) } : { op: 'list', id: '' }),
  ])();
  // The few that are large: limits of megabytes, a full library.
  if (big > 0 && chance(0.3)) {
    big--;
    return { ...pick<() => any>([
      () => ({ op: 'put', id, body: { items: ['x'.repeat(8 * 1024 * 1024 - 4 + int(3))], ...(chance(0.3) ? { baseUpdatedAt: pick([-1, 1.5]) } : {}) } }),
      () => ({ op: 'append', id, body: { text: 'x'.repeat(65_000) } }), () => ({ op: 'append', id: 's', body: { text: 'y' } }),
      () => ({ op: 'append', id, body: { text: 'x'.repeat(65_536 + int(2)), images: chance(0.5) ? Array.from({ length: 3 }, () => ({ name: 'i', dataUrl: 'data:image/png;base64,' + 'A'.repeat(1_999_978 + int(2)) })) : undefined } }),
      () => ({ op: 'append', id, body: { images: [{ name: 'i', dataUrl: 'data:image/png;base64,' + 'A'.repeat(2_899_978 + int(2)) }] } }),
      () => ({ op: 'add_sent', id, body: { text: ' '.repeat(262_143 + int(2)) + 'x' } }), () => ({ op: 'add', id: '', body: { text: 'x'.repeat(65_536 + int(2)) } }),
      () => ({ op: 'add', id: '', body: { text: ' '.repeat(30) + 'x'.repeat(65_506 + int(2)) } }),
      () => ({ op: 'import', id: '', body: { snippets: Array.from({ length: 500 + int(2) }, (_, i) => ({ text: 'n' + i, createdAt: 5 })) } }),
      () => ({ op: 'import', id: '', body: { snippets: Array.from({ length: 498 }, (_, i) => ({ text: 'm' + i })) } }),
    ])(), now };
  }
  return { ...s, now };
};
const runs: string[] = [], want: string[] = [];
for (let i = 0; i < N; i++) {
  fresh(); big = i % 200 === 0 ? 4 : 0;
  const run: string[] = [], got: any[] = [], known: number[] = [];
  const many = i % 400 === 1 ? 1250 : 2 + int(14);
  for (let j = 0; j < many; j++) {
    // As it is after the body was read.
    const s = JSON.parse(JSON.stringify(many > 100 && j < 1230 ? { op: 'add_sent', id: 's', body: { text: 'p' + j }, now } : step(known)));
    run.push(JSON.stringify(s)); const a = await call(s); got.push(a);
    if (a[1]?.updatedAt) known.push(a[1].updatedAt);
  }
  runs.push('[' + run.join(',') + ']'); want.push(JSON.stringify(got));
}
const got = execFileSync(bin, { input: runs.join('\n') + '\n', maxBuffer: 2 ** 30 }).toString().trimEnd().split('\n');
let bad = 0;
runs.forEach((r, i) => {
  if (got[i] === want[i] || bad++ > 4) return;
  const a = JSON.parse(want[i]), b = JSON.parse(got[i] ?? '[]'), at = a.findIndex((x: any, j: number) => JSON.stringify(x) !== JSON.stringify(b[j]));
  console.log(`run ${i} step ${at}:`, JSON.stringify(JSON.parse(r)[at]).slice(0, 400), '\n  node', JSON.stringify(a[at]).slice(0, 600), '\n  rust', JSON.stringify(b[at] ?? null).slice(0, 600));
});
console.log(bad ? `${bad} of ${N} differ` : `${N} of ${N} match (seed ${seed0})`);
process.exit(bad ? 1 : 0);
