// Phone writes live (plan S5b), run by `SCRIPT=phone-writes-live.mts mobile-live.sh`: on plain Node and the front door
// (LITEPLUS_AUTH=1), the Mac starts two fake claude sessions and shares one. A paired phone, then a browser signed in
// with the password from the home-network address, change the shared one (title, remark, flags, colour, queue, sent
// prompts, pin order), copy it, and try the same on the hidden one and the Mac-only remote-visible switch. Last, they
// restart, kill and remove sessions. Ids, times and paths are masked by side.
import { mkdirSync } from 'node:fs';

import { type Side, STRONG, ask, finish, launch, pairPhone, sessions, sides, sleep, step, truth } from './phone-harness.mts';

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
  s.vars.browser = /auth_token=([0-9a-f]+)/.exec(r.setCookie ?? '')?.[1] ?? r.body?.token ?? '';
});
truth('the browser has a session', (s) => s.vars.browser.length === 64);

/** The fields a write changes, as the Mac sees them. */
const FIELDS = ['title', 'remark', 'muted', 'alerted', 'pinned', 'pinOrder', 'accentColor', 'characterModel', 'aiPopup', 'remoteVisible', 'queueCount'];
async function card(s: Side, id: string) {
  const c = (await sessions(s))[id] ?? {};
  return Object.fromEntries(FIELDS.map((f) => [f, c[f] ?? null]));
}

async function writes(who: string, bearer: (s: Side) => string) {
  const put = (s: Side, path: string, body: unknown) => ask(s, path, { method: 'PUT', bearer: bearer(s), body });
  const post = (s: Side, path: string, body: unknown = {}) => ask(s, path, { method: 'POST', bearer: bearer(s), body });
  const edits: [string, unknown][] = [
    ['title', { title: `${who} title` }],
    ['remark', { remark: `${who} note` }],
    ['muted', { muted: true }],
    ['alerted', { alerted: true }],
    ['pinned', { pinned: true }],
    ['accent-color', { color: '#ff8800' }],
    ['character-model', { model: 'robot' }],
    ['ai-popup', { aiPopupEnabled: false }],
    ['accent-color', { color: '' }],
    ['remark', 'not an object'],
    ['title', { title: 42 }],
  ];
  for (const [action, body] of edits) {
    await step(`${who}: shared ${action} ${JSON.stringify(body)}`, (s) => put(s, `/api/sessions/${s.vars.a}/${action}`, body));
    await step(`${who}: hidden ${action}`, (s) => put(s, `/api/sessions/${s.vars.b}/${action}`, body));
  }
  await step(`${who}: the Mac sees the shared card changed`, async (s) => ({ status: 200, body: await card(s, s.vars.a) }));
  await step(`${who}: and the hidden one not`, async (s) => ({ status: 200, body: await card(s, s.vars.b) }));
  await step(`${who}: share the hidden one`, (s) => put(s, `/api/sessions/${s.vars.b}/remote-visible`, { remoteVisible: true }));
  await step(`${who}: unshare the shared one`, (s) => put(s, `/api/sessions/${s.vars.a}/remote-visible`, { remoteVisible: false }));
  await step(`${who}: pin order of the shared`, (s) => put(s, '/api/pinned-order', { sessionIds: [s.vars.a] }));
  await step(`${who}: pin order naming the hidden`, (s) => put(s, '/api/pinned-order', { sessionIds: [s.vars.a, s.vars.b] }));
  await step(`${who}: pin order, bad body`, (s) => put(s, '/api/pinned-order', { sessionIds: 'x' }));
  await step(`${who}: queue of the shared`, (s) => put(s, `/api/sessions/${s.vars.a}/queue`, { items: [{ id: `q-${who}`, text: `from ${who}` }] }));
  await step(`${who}: queue of the hidden`, (s) => put(s, `/api/sessions/${s.vars.b}/queue`, { items: [{ id: 'q', text: 'x' }] }));
  await step(`${who}: sent prompt`, (s) => post(s, `/api/sessions/${s.vars.a}/queue/sent`, { text: `sent by ${who}` }));
  await step(`${who}: sent prompts`, async (s) => { const r = await ask(s, `/api/sessions/${s.vars.a}/queue/sent`, { bearer: bearer(s) }); return { status: r.status, body: (r.body?.sent ?? []).map((x: any) => x.text) }; });
  await step(`${who}: queue resume`, (s) => post(s, `/api/sessions/${s.vars.a}/queue/resume`));
  await step(`${who}: queue resume of the hidden`, (s) => post(s, `/api/sessions/${s.vars.b}/queue/resume`));
  await step(`${who}: the Mac sees the queue`, async (s) => ({ status: 200, body: (await ask(s, `/api/sessions/${s.vars.a}/queue`, { local: true, cookie: true })).body?.items ?? null }));
  await step(`${who}: snippets`, async (s) => { const r = await ask(s, '/api/snippets', { bearer: bearer(s) }); return { status: r.status, body: (r.body?.snippets ?? []).map((x: any) => x.text) }; });
  await step(`${who}: add a snippet`, async (s) => { const r = await post(s, '/api/snippets', { text: `saved by ${who}` }); return { status: r.status, body: (r.body?.snippets ?? []).map((x: any) => x.text) }; });
}

await writes('phone', (s) => s.vars.session);
await writes('browser', (s) => s.vars.browser);

// Copies: a fork or clone a remote client asks for is shared with it.
for (const [who, bearer] of [['phone', (s: Side) => s.vars.session], ['browser', (s: Side) => s.vars.browser]] as const) {
  for (const kind of ['fork', 'clone']) {
    await step(`${who}: ${kind} the hidden`, (s) => ask(s, `/api/sessions/${s.vars.b}/${kind}`, { method: 'POST', bearer: bearer(s), body: {} }));
    await step(`${who}: ${kind} the shared`, (s) => ask(s, `/api/sessions/${s.vars.a}/${kind}`, { method: 'POST', bearer: bearer(s), body: {} }), (s, r) => {
      s.vars[`${who}-${kind}`] = r.body?.terminalId ?? '';
    });
  }
}
await sleep(1500);
await step('the copies are shared', async (s) => {
  const all = Object.values(await sessions(s));
  const copies = ['phone-fork', 'phone-clone', 'browser-fork', 'browser-clone'].map((k) => all.find((c: any) => c.terminalId === s.vars[k]) as any);
  return { status: 200, body: copies.map((c) => (c ? { remoteVisible: c.remoteVisible ?? null, title: c.title } : null)) };
});

// Typing into a terminal: a phone only while the agent is in front; a remote device only as itself.
const write = (s: Side, terminal: string, bearer: string, body: unknown, client?: string) =>
  ask(s, `/api/terminals/${terminal}/write`, { method: 'POST', bearer, body, headers: client ? { 'x-aasc-client-id': client } : {} });
await step('phone: type into the shared terminal', (s) => write(s, s.vars.ta, s.vars.session, { data: 'hi' }, 'phone-1'));
await step('phone: type into the hidden terminal', (s) => write(s, s.vars.tb, s.vars.session, { data: 'hi' }, 'phone-1'));
await step('browser: type without a device id', (s) => write(s, s.vars.ta, s.vars.browser, { data: 'hi' }));
await step('browser: type as itself', (s) => write(s, s.vars.ta, s.vars.browser, { data: 'echo typed\r' }, 'browser-1'));
await step('browser: type nothing', (s) => write(s, s.vars.ta, s.vars.browser, { data: '' }, 'browser-1'));
await step('browser: type into the hidden terminal', (s) => write(s, s.vars.tb, s.vars.browser, { data: 'hi' }, 'browser-1'));
await step('browser: type into no terminal', (s) => write(s, 'term-none', s.vars.browser, { data: 'hi' }, 'browser-1'));
await step('the browser drives the shared session', async (s) => {
  const r = await ask(s, '/api/presence', { local: true, cookie: true });
  return { status: r.status, body: (r.body?.data?.controllers ?? []).map((c: any) => [c.sessionId, c.clientId, c.label]) };
});
await step('a second browser signs in', (s) => ask(s, '/api/auth/login', { method: 'POST', body: { password: STRONG } }), (s, r) => {
  s.vars.browser2 = /auth_token=([0-9a-f]+)/.exec(r.setCookie ?? '')?.[1] ?? '';
});
await step('it types as the first browser', (s) => write(s, s.vars.ta, s.vars.browser2, { data: 'hi' }, 'browser-1'));
await step('it types as itself', (s) => write(s, s.vars.ta, s.vars.browser2, { data: 'hi' }, 'browser-2'));
const typed = new Map<Side, boolean>();
await step('the Mac sees the typing', async (s) => {
  await sleep(800);
  const r = await ask(s, `/api/terminals/${s.vars.ta}/output`, { local: true, cookie: true });
  typed.set(s, Buffer.from(r.body?.output ?? '', 'base64').toString().includes('echo typed'));
  return { status: r.status, body: typed.get(s) };
});
truth('the typing reached the terminal', (s) => typed.get(s) === true);

// Last: what ends a session.
const phone = (s: Side) => s.vars.session;
await step('phone: restart the hidden terminal', (s) => ask(s, `/api/sessions/${s.vars.b}/restart-terminal`, { method: 'POST', bearer: phone(s), body: {} }));
await step('phone: reconnect the hidden terminal', (s) => ask(s, `/api/sessions/${s.vars.b}/reconnect-terminal`, { method: 'POST', bearer: phone(s), body: {} }));
await step('phone: kill the hidden', (s) => ask(s, `/api/sessions/${s.vars.b}/kill`, { method: 'POST', bearer: phone(s), body: { confirm: true } }));
await step('phone: remove the hidden', (s) => ask(s, `/api/sessions/${s.vars.b}`, { method: 'DELETE', bearer: phone(s) }));
await step('phone: close the hidden terminal', (s) => ask(s, `/api/terminals/${s.vars.tb}`, { method: 'DELETE', bearer: phone(s) }));
await step('Mac: share the first again', (s) => ask(s, `/api/sessions/${s.vars.a}/remote-visible`, { method: 'PUT', local: true, cookie: true, body: { remoteVisible: true } }));
await step('phone: kill the shared unconfirmed', (s) => ask(s, `/api/sessions/${s.vars.a}/kill`, { method: 'POST', bearer: phone(s), body: {} }));
await step('phone: kill the shared', async (s) => {
  const r = await ask(s, `/api/sessions/${s.vars.a}/kill`, { method: 'POST', bearer: phone(s), body: { confirm: true } });
  const pid = r.body?.pid;
  return { status: r.status, body: { ...r.body, pid: typeof pid === 'number' && pid > 0, killedPid: r.body?.killedPid === pid } };
});
await step('Mac: the shared one ended', async (s) => ({ status: 200, body: (await sessions(s))[s.vars.a]?.status ?? null }));
await sleep(1000);
await step('phone: resume the shared', async (s) => { const r = await ask(s, `/api/sessions/${s.vars.a}/resume`, { method: 'POST', bearer: phone(s), body: {} }); return { status: r.status, ok: r.body?.ok ?? null, error: r.body?.error ?? null }; });
await sleep(1000);
await step('phone: remove the shared', (s) => ask(s, `/api/sessions/${s.vars.a}`, { method: 'DELETE', bearer: phone(s) }));
await step('Mac: the hidden one is still there', async (s) => ({ status: 200, body: !!(await sessions(s))[s.vars.b] }));
finish();
