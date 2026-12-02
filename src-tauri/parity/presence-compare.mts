// Devices, batons, the restore claim and the rooms: runs of random calls through the TypeScript and the Rust port.
// Args: replay binary, cases, seed, repo, scratch folder.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
const [bin, count, seed0, repo] = process.argv.slice(2), N = Number(count);
const say = console.log; console.log = () => {};
const P = await import(join(repo, 'server/presenceManager.ts')), R = await import(join(repo, 'server/roomsMirror.ts'));
const Q = await import(join(repo, 'server/roomsRouter.ts')), V = await import(join(repo, 'server/sessionVisibility.ts'));
const { ROOM_COLOR_PALETTE: PALETTE } = await import(join(repo, 'src/lib/roomColor.ts'));
const express = (await import(join(repo, 'node_modules/express/index.js'))).default;
let seed = Number(seed0);
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (n: number) => Math.floor(rnd() * n), pick = <T,>(a: readonly T[]): T => a[int(a.length)], chance = (p: number) => rnd() < p;
const CLIENTS = ['a', 'b', 'c', 'd', '7', ''], SESSIONS = ['s1', 's2', 's3', 's4', '12', '3'];
const LABELS = ['Mac', ' Phone ', '', 'a\nb', '\x00x\x1f\x7f\x9f y', 'x'.repeat(60), 'x'.repeat(59) + ' y', 'x'.repeat(61), 'x'.repeat(59) + '😀', '\u0085', '﻿z  w', 'é  \t è', '  \x00 '];
let clock = 1_900_000_000_000, live = 0;
const call = (): [string, ...unknown[]] => {
  const c = pick(CLIENTS), s = pick(SESSIONS), l = pick(LABELS);
  return pick<() => [string, ...unknown[]]>([
    () => ['register', c || 'a', l, pick(['127.0.0.1', '::1', '10.0.0.2', '']), chance(0.5), chance(0.3)],
    () => ['register', c || 'a', l, '', chance(0.5), chance(0.3)],
    () => ['unregister', c, chance(0.3)], () => ['unregister', c, chance(0.3)],
    () => ['claim', c, l, live = chance(0.5) ? 0 : int(3)], () => ['release', c], () => ['holds', c],
    () => ['take', s, c, l], () => ['note', s, c, chance(0.6)], () => ['note', s, c, chance(0.6)],
    () => ['give', s, c], () => ['giveAll', c], () => ['migrate', s, pick(SESSIONS)], () => ['drop', s],
    () => ['writer'], () => ['mayWrite', c], () => ['state'], () => ['seen', pick(SESSIONS)], () => ['held', s], () => ['label', l],
    () => { clock += pick([0, 0, 1, 59_999, 60_000, 5]); return ['at', clock]; },
  ])();
};
const run = (steps: [string, ...any[]][]) => {
  let now = 0; P._resetForTests(() => now);
  return steps.map(([op, a, b, c, d, e]) => {
    if (op === 'at') { now = a; return null; }
    switch (op) {
      case 'register': P.registerClient({ clientId: a, label: b, address: c, isLocal: d, cli: e }); return null;
      case 'unregister': P.unregisterClient(a, { cli: b }); return null;
      case 'claim': return P.claimWorkspaceRestore({ clientId: a, label: b, liveSessionCount: c });
      case 'release': return P.releaseWorkspaceRestore(a);
      case 'holds': return [P.holdsRestoreClaim(a), P.getRestoreClaim()?.label ?? null];
      case 'take': return P.claimControl(a, b, { label: c });
      case 'note': P.noteControlActivity(a, b, c); return null;
      case 'give': return P.releaseControl(a, b);
      case 'giveAll': return P.releaseAllControls(a);
      case 'migrate': P.migrateControl(a, b); return null;
      case 'drop': P.dropControl(a); return null;
      case 'writer': return P.getWorkspaceWriter();
      case 'mayWrite': return P.canWriteWorkspace(a);
      case 'held': return P.getController(a);
      case 'label': return P.sanitizeDeviceLabel(a);
      case 'seen': { const s = P.presenceSnapshot(); return { ...s, controllers: s.controllers.filter((x: any) => x.sessionId !== a) }; }
      default: return P.presenceSnapshot();
    }
  });
};
// Rooms.
const IDS = ['r1', 'r2', 'r3', '10', 'x'.repeat(128), 'x'.repeat(129), '', 7, null, undefined];
const OLD = ['s1', 's2', 's3', 'old1', 'gone', 'x'.repeat(200), 'x'.repeat(201), ''];
const NAMES = ['Room', '  Room ', '', '   ', 'a\nb', '\u0085', 'x'.repeat(100), 'x'.repeat(101), ` ${'x'.repeat(100)}\n`, 'é\x9f', 5, null, undefined, '﻿q '];
const opOf = (): any => {
  const type = pick(['create', 'rename', 'color', 'alert-level', 'delete', 'move', 'reorder', 'reorder', 'nope', undefined, 5]);
  const o: any = { type };
  const put = (k: string, v: unknown) => { if (v !== undefined) o[k] = v; };
  const id = () => pick(chance(0.8) ? IDS.slice(0, 4) : IDS), sid = () => pick(chance(0.8) ? OLD.slice(0, 5) : [...OLD, 5, null]);
  if (type === 'create') { put('name', pick(chance(0.7) ? NAMES.slice(0, 2) : NAMES)); if (chance(0.7)) put('sessionId', sid()); }
  if (type === 'rename') { put('roomId', id()); put('name', pick(chance(0.7) ? NAMES.slice(0, 2) : NAMES)); }
  if (type === 'color') { put('roomId', id()); put('color', pick([...PALETTE, null, '#000', '', 5, undefined])); }
  if (type === 'alert-level') { put('roomId', id()); put('level', pick(['silent', 'quiet', 'normal', 'loud', 'urgent', 'x', null, undefined, 5])); }
  if (type === 'delete') put('roomId', id());
  if (type === 'move') { put('sessionId', sid()); put('roomId', chance(0.2) ? null : id()); }
  if (type === 'reorder') put('roomIds', chance(0.05) ? pick([[], 'r1', null]) : chance(0.03) ? Array.from({ length: 200 + int(2) }, (_, i) => `q${i}`) : Array.from({ length: 1 + int(3) }, id).map((v) => v ?? null));
  if (chance(0.06)) o.extra = 1;
  return chance(0.1) ? Object.fromEntries(Object.entries(o).reverse()) : chance(0.02) ? pick<any>([null, [], 5, 'x']) : o;
};
const roomsOf = () => IDS.slice(0, 4).filter(() => chance(0.8)).map((id) => ({ id, name: 'N', sessionIds: Array.from({ length: int(4) }, () => pick(OLD.slice(0, 6))), collapsed: false, createdAt: 0 }));
const lookup = () => Object.fromEntries(OLD.slice(0, 4).filter(() => chance(0.85)).map((id) => [id, [pick(['s1', 's2', 's3']), chance(0.6)]]));
const cases: unknown[] = [], want: string[] = [], kinds: string[] = [];
for (let i = 0; i < N; i++) {
  if (i % 4 === 0) { clock = 1_900_000_000_000; const steps: any[] = [['at', clock], ...Array.from({ length: 8 + int(25) }, call)]; cases.push(['presence', steps]); want.push(JSON.stringify(run(steps as any))); kinds.push('presence'); continue; }
  if (i % 4 === 1) { const op = opOf(); cases.push(['op', op]); const o = R.parseRoomOp(op); want.push(JSON.stringify(o)); kinds.push(o ? 'op' : 'op refused'); continue; }
  if (i % 4 === 2) {
    const rooms = roomsOf(), seen: any = lookup(), get = (id: string) => (Object.hasOwn(seen, id) ? { sessionId: seen[id][0], remoteVisible: seen[id][1] } : null);
    cases.push(['view', rooms, seen]);
    want.push(JSON.stringify([R.roomsViewFor(rooms, false, get), R.roomsViewFor(rooms, true, get), rooms.map((r: any) => R.hiddenSessionCount(r, false, get))])); kinds.push('view'); continue;
  }
  // The whole route, with its budget: a few changes by a few devices as time passes.
  const rooms = roomsOf(), seen: any = lookup(), get = (id: string) => (Object.hasOwn(seen, id) ? { sessionId: seen[id][0], remoteVisible: seen[id][1] } : null);
  let now = 1_900_000_000_000, isLocal = true, client = 'a', sent: unknown[] = [], owner: string | null = 'w', n = 0;
  const steps = Array.from({ length: chance(0.2) ? 60 : 6 }, () => [pick([0, 0, 1, 9_999, 10_000, 3_000]) * (chance(0.15) ? 1 : 0), chance(0.5), pick(['a', 'a', 'a', 'b', '']), chance(0.9), chance(0.05) ? null : opOf()]);
  const svc = Q.createRoomsService({ seed: () => rooms, isLocal: () => isLocal, clientId: () => client, canWriteRooms: () => true, roomOwner: () => owner, getSession: get, publish: () => {}, sendToClient: (c: string, m: unknown) => { sent.push(m); return 1; }, newOpId: () => `op${n++}`, now: () => now });
  const layer = svc.router.stack.find((l: any) => l.route?.path === '/rooms/ops' && l.route.methods.post).route.stack[0].handle;
  const out: unknown[] = [];
  for (const [dt, loc, cl, own, op] of steps as any[]) {
    now += dt; isLocal = loc; client = cl; owner = own ? 'w' : null; sent = [];
    const res: any = { code: 200, status(c: number) { this.code = c; return this; }, json(b: unknown) { this.body = b; } };
    await layer({ body: op, ip: '1.2.3.4' }, res);
    out.push([res.code, res.body, sent]);
  }
  cases.push(['route', rooms, seen, steps]); want.push(JSON.stringify(out)); for (const o of out as any[]) kinds.push(`route ${o[0]}`);
}
const got = execFileSync(bin, { input: cases.map((c) => JSON.stringify(c)).join('\n') + '\n', maxBuffer: 1 << 30 }).toString().trimEnd().split('\n');
let same = 0, shown = 0;
want.forEach((w, i) => { if (w === got[i]) same++; else if (shown++ < 3) say('DIFFER', JSON.stringify(cases[i]).slice(0, 1500), '\n node', w.slice(0, 1500), '\n rust', got[i]?.slice(0, 1500)); });
const tally: Record<string, number> = {}; for (const k of kinds) tally[k] = (tally[k] ?? 0) + 1;
say(`${same}/${want.length} match (${Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(', ')})`);
process.exit(same === want.length ? 0 : 1);
