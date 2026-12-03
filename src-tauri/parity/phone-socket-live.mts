// Phone and browser sockets live (plan S5b part 3), run by `AGENT_NAMED=1 SCRIPT=phone-socket-live.mts mobile-live.sh`:
// on plain Node and the front door (LITEPLUS_AUTH=1), the Mac starts two fake claude sessions and shares one. A paired
// phone and a browser signed in from the home network open live sockets: the snapshot holds the shared card and counts
// the hidden one, the presence shows only the shared session's driver, a card's update reaches them only while it is
// shared, a hidden terminal can't be watched, the phone types into the shared agent, an anonymous socket and one
// using another sign-in's id can't type, a queue count only lands on the shared card; un-sharing takes the terminal
// and the card away, the device list shows the phone online, revoking the phone ends its socket and a password change
// ends the browser's with 4001. Ids, times and paths are masked by side.
import { mkdirSync } from 'node:fs';
import WebSocket from 'ws';

import { LAN, NEWER, type Side, STRONG, ask, finish, launch, pairPhone, sessions, sides, sleep, step, truth } from './phone-harness.mts';

type Sock = { ws: WebSocket; got: any[]; closed: Promise<number>; code: number | null };

/** A live socket from the home network, signed in with a bearer token or a cookie, under a device id (or none). */
function open(s: Side, o: { bearer?: string; cookie?: string; client?: string; label?: string }): Promise<Sock> {
  const q = new URLSearchParams();
  if (o.client) q.set('clientId', o.client);
  q.set('label', o.label ?? 'Device');
  const headers: Record<string, string> = {};
  if (o.bearer) headers.authorization = `Bearer ${o.bearer}`;
  if (o.cookie) headers.cookie = `auth_token=${o.cookie}`;
  const ws = new WebSocket(`ws://${LAN}:${s.port}/ws?${q}`, { headers });
  const sock: Sock = { ws, got: [], closed: Promise.resolve(0), code: null };
  sock.closed = new Promise((r) => ws.on('close', (code) => { sock.code = code; r(code); }));
  ws.on('message', (d) => { try { sock.got.push(JSON.parse(d.toString())); } catch { /* not JSON */ } });
  ws.on('error', () => {});
  return new Promise((r) => {
    ws.on('open', async () => {
      for (let i = 0; i < 40 && !sock.got.some((m) => m.type === 'snapshot'); i++) await sleep(50);
      r(sock);
    });
    ws.on('close', () => r(sock));
  });
}
const send = (k: Sock, m: unknown) => k.ws.send(JSON.stringify(m));
/** Each side's sockets, by name (kept out of `vars`). */
const socks = new Map<Side, Record<string, Sock>>(sides.map((s) => [s, {}]));
const sock = (s: Side, name: string) => socks.get(s)![name];
const named = (s: Side, id: unknown) => (id === s.vars.a ? 'shared' : id === s.vars.b ? 'hidden' : id === s.vars.ta ? 'shared-terminal' : id === s.vars.tb ? 'hidden-terminal' : typeof id === 'string' ? 'other' : id);
/** The messages a socket got since `from`, with their ids named. */
const since = (s: Side, k: Sock, from: number, keep: (m: any) => boolean = () => true) =>
  k.got.slice(from).filter(keep).map((m) => ({ type: m.type, about: named(s, m.sessionId ?? m.session?.sessionId ?? m.terminalId), reason: m.reason ?? null }));
const lastPresence = (s: Side, k: Sock) => {
  const p = [...k.got].reverse().find((m) => m.type === 'presence_update') ?? {};
  return {
    devices: (p.devices ?? []).map((d: any) => [d.clientId, d.isLocal]).sort(),
    controllers: (p.controllers ?? []).map((c: any) => [named(s, c.sessionId), c.clientId]).sort(),
  };
};
const output = async (s: Side, t: string) => Buffer.from((await ask(s, `/api/terminals/${t}/output`, { local: true, cookie: true })).body?.output ?? '', 'base64').toString();

/** A step whose answers SHOW=1 prints, to see what each side said. */
async function look(what: string, f: (s: Side) => Promise<any>) {
  const got = await step(what, f);
  if (process.env.SHOW) console.log(`SHOW ${what}: ${got.map((g: any) => JSON.stringify([g.status, g.body])).join(' | ')}`);
}

await pairPhone();
for (const s of sides) {
  const home = (await ask(s, '/api/folders?path=~', { bearer: s.vars.session })).body?.data?.home ?? '';
  s.vars.work = `${home}/work/app`;
  mkdirSync(s.vars.work, { recursive: true });
  const [a, b] = [await launch(s, 'Shared'), await launch(s, 'Hidden')];
  Object.assign(s.vars, { a: a.id, ta: a.terminal, b: b.id, tb: b.terminal });
}
truth('both sessions started on each side', (s) => !!(s.vars.a && s.vars.b && s.vars.ta && s.vars.tb));
await step('share the first', (s) => ask(s, `/api/sessions/${s.vars.a}/remote-visible`, { method: 'PUT', local: true, cookie: true, body: { remoteVisible: true } }));
await step('sign a browser in from the home network', (s) => ask(s, '/api/auth/login', { method: 'POST', body: { password: STRONG } }), (s, r) => {
  s.vars.browser = /auth_token=([0-9a-f]+)/.exec(r.setCookie ?? '')?.[1] ?? '';
});
// The Mac drives both sessions under its own ids, so the presence names a driver for each.
await step('the Mac types into both', async (s) => {
  for (const [t, id] of [[s.vars.ta, 'mac-1'], [s.vars.tb, 'mac-2']]) {
    await ask(s, `/api/terminals/${t}/write`, { method: 'POST', local: true, cookie: true, body: { data: '/noop\r' }, headers: { 'x-aasc-client-id': id } });
  }
  return { status: 200, body: null };
});

await look('the Mac sees both drivers', async (s) => {
  const r = await ask(s, '/api/presence', { local: true, cookie: true });
  return { status: r.status, body: (r.body?.data?.controllers ?? []).map((c: any) => [named(s, c.sessionId), c.clientId]).sort() };
});
await look('a socket with no sign-in', async (s) => {
  const k = await open(s, { client: 'nobody' });
  await k.closed;
  return { status: k.code, body: k.got.length };
});
await look('the phone opens its socket', async (s) => {
  const k = await open(s, { bearer: s.vars.session, client: 'phone-1', label: 'Phone' });
  socks.get(s)!.phone = k;
  const snap = k.got.find((m) => m.type === 'snapshot') ?? {};
  return { status: 200, body: { open: k.code === null, cards: Object.keys(snap.sessions ?? {}).map((id) => named(s, id)).sort(), hiddenCount: snap.hiddenCount, team: typeof snap.teams } };
});
await look('it sees its own presence, not the hidden driver', async (s) => {
  await sleep(300);
  return { status: 200, body: lastPresence(s, sock(s, 'phone')) };
});
await look('the browser opens one', async (s) => {
  const k = await open(s, { cookie: s.vars.browser, client: 'browser-1', label: 'Browser' });
  socks.get(s)!.browser = k;
  const snap = k.got.find((m) => m.type === 'snapshot') ?? {};
  await sleep(300);
  return { status: 200, body: { cards: Object.keys(snap.sessions ?? {}).map((id) => named(s, id)).sort(), hiddenCount: snap.hiddenCount, phoneSees: lastPresence(s, sock(s, 'phone')) } };
});
await look('a socket under the phone’s id, signed in as the browser', async (s) => {
  const k = await open(s, { cookie: s.vars.browser, client: 'phone-1' });
  socks.get(s)!.borrowed = k;
  await sleep(200);
  return { status: 200, body: { open: k.code === null, sees: lastPresence(s, k) } };
});
await look('an anonymous browser socket', async (s) => {
  const k = await open(s, { cookie: s.vars.browser });
  socks.get(s)!.anon = k;
  return { status: 200, body: { open: k.code === null, snapshot: k.got.some((m) => m.type === 'snapshot') } };
});

let mark = new Map<Side, number>();
await look('both agents answer the Mac', async (s) => {
  mark.set(s, sock(s, 'phone').got.length);
  for (const t of [s.vars.tb, s.vars.ta]) await ask(s, `/api/terminals/${t}/write`, { method: 'POST', local: true, cookie: true, body: { data: 'busy work\r' }, headers: { 'x-aasc-client-id': t === s.vars.ta ? 'mac-1' : 'mac-2' } });
  await sleep(1500);
  const updates = since(s, sock(s, 'phone'), mark.get(s)!, (m) => m.type === 'session_update');
  return { status: 200, body: [...new Set(updates.map((u) => u.about))].sort() };
});

await look('the phone asks for the hidden terminal', async (s) => {
  const k = sock(s, 'phone');
  const from = k.got.length;
  send(k, { type: 'terminal_subscribe', terminalId: s.vars.tb });
  await sleep(600);
  return { status: 200, body: since(s, k, from, (m) => m.terminalId === s.vars.tb) };
});
await look('and for the shared one', async (s) => {
  const k = sock(s, 'phone');
  const from = k.got.length;
  send(k, { type: 'terminal_subscribe', terminalId: s.vars.ta });
  await sleep(600);
  return { status: 200, body: [...new Set(since(s, k, from, (m) => m.terminalId === s.vars.ta).map((m) => m.type))].sort() };
});
await look('the phone types into the shared agent', async (s) => {
  send(sock(s, 'phone'), { type: 'terminal_input', terminalId: s.vars.ta, data: 'from the phone socket\r' });
  await sleep(800);
  return { status: 200, body: (await output(s, s.vars.ta)).includes('answering: from the phone socket') };
});
await look('the Mac\u2019s own window drives the hidden one', async (s) => {
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws?clientId=mac-window&label=Mac`, { headers: { cookie: `auth_token=${s.cookie}` } });
  const k: Sock = { ws, got: [], closed: new Promise((r) => ws.on('close', r)), code: null };
  ws.on('message', (d) => { try { k.got.push(JSON.parse(d.toString())); } catch { /* not JSON */ } });
  await new Promise((r) => { ws.on('open', r); ws.on('error', r); });
  for (let i = 0; i < 40 && !k.got.some((m) => m.type === 'snapshot'); i++) await sleep(50);
  socks.get(s)!.mac = k;
  send(k, { type: 'terminal_subscribe', terminalId: s.vars.tb });
  await sleep(300);
  send(k, { type: 'terminal_input', terminalId: s.vars.tb, data: 'from the Mac window\r' });
  await sleep(800);
  return { status: 200, body: { cards: Object.keys(k.got.find((m) => m.type === 'snapshot')?.sessions ?? {}).map((id) => named(s, id)).sort(), typed: (await output(s, s.vars.tb)).includes('answering: from the Mac window') } };
});
await look('the phone drives the shared session now; a new socket tells the presence', async (s) => {
  socks.get(s)!.watcher = await open(s, { cookie: s.vars.browser });
  await sleep(300);
  const mac = (await ask(s, '/api/presence', { local: true, cookie: true })).body?.data?.controllers ?? [];
  return { status: 200, body: { phone: lastPresence(s, sock(s, 'phone')).controllers, mac: mac.map((c: any) => [named(s, c.sessionId), c.clientId]).sort() } };
});
await look('the anonymous socket and the borrowed id type into it', async (s) => {
  for (const name of ['anon', 'borrowed']) {
    send(sock(s, name), { type: 'terminal_subscribe', terminalId: s.vars.ta });
    await sleep(200);
    send(sock(s, name), { type: 'terminal_input', terminalId: s.vars.ta, data: `typed by ${name}\r` });
  }
  await sleep(800);
  const out = await output(s, s.vars.ta);
  return { status: 200, body: { anon: out.includes('answering: typed by anon'), borrowed: out.includes('answering: typed by borrowed') } };
});
await look('the browser types under its own id', async (s) => {
  const k = sock(s, 'browser');
  send(k, { type: 'terminal_subscribe', terminalId: s.vars.ta });
  await sleep(200);
  send(k, { type: 'terminal_input', terminalId: s.vars.ta, data: 'from the browser socket\r' });
  await sleep(800);
  return { status: 200, body: (await output(s, s.vars.ta)).includes('answering: from the browser socket') };
});
await look('the phone sets queue counts', async (s) => {
  send(sock(s, 'phone'), { type: 'update_queue_count', sessionId: s.vars.b, count: 4 });
  send(sock(s, 'phone'), { type: 'update_queue_count', sessionId: s.vars.a, count: 3 });
  await sleep(600);
  const all = await sessions(s);
  return { status: 200, body: { shared: all[s.vars.a]?.queueCount ?? null, hidden: all[s.vars.b]?.queueCount ?? null } };
});
await look('the device list shows the phone online', async (s) => {
  const r = await ask(s, '/api/mobile/devices', { local: true, cookie: true });
  return { status: r.status, body: (r.body?.data?.devices ?? []).map((d: any) => [d.label, d.online]) };
});

await look('the Mac stops sharing it', async (s) => {
  mark = new Map(sides.map((x) => [x, sock(x, 'phone').got.length]));
  await ask(s, `/api/sessions/${s.vars.a}/remote-visible`, { method: 'PUT', local: true, cookie: true, body: { remoteVisible: false } });
  await sleep(800);
  return { status: 200, body: since(s, sock(s, 'phone'), mark.get(s)!, (m) => ['terminal_closed', 'session_removed', 'session_update'].includes(m.type)) };
});
await look('and the phone can no longer type there', async (s) => {
  send(sock(s, 'phone'), { type: 'terminal_input', terminalId: s.vars.ta, data: 'after unsharing\r' });
  await sleep(800);
  return { status: 200, body: (await output(s, s.vars.ta)).includes('answering: after unsharing') };
});
await look('nor see its driver', async (s) => ({ status: 200, body: lastPresence(s, sock(s, 'phone')).controllers }));

await look('the Mac revokes the phone', async (s) => {
  const r = await ask(s, `/api/mobile/devices/${s.vars.device}`, { method: 'DELETE', local: true, cookie: true });
  const code = await Promise.race([sock(s, 'phone').closed, sleep(3000).then(() => null)]);
  return { status: r.status, body: { closed: code !== null } };
});
await look('the password changes', async (s) => {
  const r = await ask(s, '/api/auth/password', { method: 'POST', body: { current: STRONG, password: NEWER }, local: true, cookie: true });
  s.cookie = /auth_token=([0-9a-f]+)/.exec(r.setCookie ?? '')?.[1] ?? s.cookie;
  const code = await Promise.race([sock(s, 'browser').closed, sleep(3000).then(() => null)]);
  return { status: r.status, body: { browser: code } };
});
for (const s of sides) for (const k of Object.values(socks.get(s)!)) k.ws.terminate();
finish();
