// Phone answers live (plan S5b part 2c), run by `AGENT_NAMED=1 SCRIPT=phone-answer-live.mts mobile-live.sh`: on plain
// Node and the front door (LITEPLUS_AUTH=1), the Mac starts two fake claude sessions (running as a program named
// claude) and shares one. Its agent asks for a permission, an always-allowable one and a question in turn; a paired
// phone, a browser signed in from the home network and the Mac answer them: bad bodies, an unknown request, the
// hidden session, no device id, answers AASC can't type, answers it types (the keys reach the terminal), an answer
// after the Mac's own, one the spinner shows was answered already, and last the phone's answers for the minute run
// out. Ids, times and paths are masked by side.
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
  s.vars.browser = /auth_token=([0-9a-f]+)/.exec(r.setCookie ?? '')?.[1] ?? '';
});
truth('the browser has a session', (s) => s.vars.browser.length === 64);

const phone = (s: Side) => s.vars.session;
const browser = (s: Side) => s.vars.browser;
/** The request each side's card waits on (kept out of `vars`: a request id is no value to mask everywhere). */
const waiting = new Map<Side, string>();
const answer = (s: Side, bearer: string | null, body: unknown, o: { client?: string; session?: string; request?: string } = {}) =>
  ask(s, `/api/sessions/${o.session ?? s.vars.a}/requests/${encodeURIComponent(o.request ?? waiting.get(s) ?? 'none')}/answer`, {
    method: 'POST',
    body,
    ...(bearer === null ? { local: true, cookie: true } : { bearer }),
    headers: o.client ? { 'x-aasc-client-id': o.client } : {},
  });
const type = (s: Side, data: string) => ask(s, `/api/terminals/${s.vars.ta}/write`, { method: 'POST', local: true, cookie: true, body: { data } });
const card = async (s: Side) => (await sessions(s))[s.vars.a] ?? {};
/** The Mac's agent asks; its request, as a card shows it. */
async function asks(what: string, line: string) {
  await step(`the agent asks: ${what}`, async (s) => {
    await type(s, `${line}\r`);
    let c: any = {};
    for (let i = 0; i < 40 && !(c = await card(s)).pendingRequest; i++) await sleep(250);
    waiting.set(s, c.pendingRequest?.id ?? '');
    const { id: _id, createdAt: _at, raisedAt, ...shown } = c.pendingRequest ?? {};
    return { status: 200, body: { status: c.status, request: shown, raisedAt: typeof raisedAt === 'number' } };
  });
  truth(`a request waits: ${what}`, (s) => !!waiting.get(s));
}
/** What reached the agent: Enter flushes the typed keys as one line, which the fake claude answers. */
const said = new Map<Side, string>();
async function flushed(what: string) {
  await step(`the Mac presses Enter: ${what}`, async (s) => {
    await sleep(1200);
    await type(s, '\r');
    await sleep(800);
    const out = Buffer.from((await ask(s, `/api/terminals/${s.vars.ta}/output`, { local: true, cookie: true })).body?.output ?? '', 'base64').toString();
    said.set(s, [...out.matchAll(/answering: ([^\r\n]*)/g)].map((m) => m[1]).join('|'));
    return { status: 200, body: said.get(s) };
  });
}

await asks('a permission', '/perm');
await step('phone: an empty body', (s) => answer(s, phone(s), {}, { client: 'phone-1' }));
await step('phone: an unknown field', (s) => answer(s, phone(s), { choice: 'deny', why: 'x' }, { client: 'phone-1' }));
await step('phone: not JSON', (s) => ask(s, `/api/sessions/${s.vars.a}/requests/${waiting.get(s)}/answer`, { method: 'POST', bearer: phone(s), raw: '{x', headers: { 'x-aasc-client-id': 'phone-1' } }));
await step('phone: an unknown request', (s) => answer(s, phone(s), { choice: 'deny' }, { client: 'phone-1', request: 'no-such-request' }));
await step('phone: the hidden session', (s) => answer(s, phone(s), { choice: 'deny' }, { client: 'phone-1', session: s.vars.b }));
await step('browser: the hidden session', (s) => answer(s, browser(s), { choice: 'deny' }, { client: 'browser-1', session: s.vars.b }));
await step('phone: an unknown session', (s) => answer(s, phone(s), { choice: 'deny' }, { client: 'phone-1', session: 'no-such-session' }));
await step('browser: no device id', (s) => answer(s, browser(s), { choice: 'deny' }));
await step('phone: always allow, which this call cannot save', (s) => answer(s, phone(s), { choice: 'allow_always' }, { client: 'phone-1' }));
await step('phone: an option, for a permission', (s) => answer(s, phone(s), { choice: 'option', optionIndex: 0 }, { client: 'phone-1' }));
await step('phone: allow once', (s) => answer(s, phone(s), { choice: 'allow_once' }, { client: 'phone-1' }));
await step('the request is gone, the phone drives', async (s) => {
  const p = (await ask(s, '/api/presence', { local: true, cookie: true })).body?.data?.controllers ?? [];
  return { status: 200, body: { request: (await card(s)).pendingRequest ?? null, drivers: p.map((c: any) => [c.sessionId, c.clientId]) } };
});
await step('phone: allow once again', (s) => answer(s, phone(s), { choice: 'allow_once' }, { client: 'phone-1' }));
await flushed('after allow once');

await asks('a question', '/question');
await step('browser: an option past the list', (s) => answer(s, browser(s), { choice: 'option', optionIndex: 5 }, { client: 'browser-1' }));
await step('browser: a typed answer with a pick too', (s) => answer(s, browser(s), { choice: 'answers', answers: [{ picks: [0], other: 'x' }] }, { client: 'browser-1' }));
await step('browser: a typed answer', (s) => answer(s, browser(s), { choice: 'answers', answers: [{ picks: [], other: '  Green\tish\u0007 ' }] }, { client: 'browser-1' }));
await flushed('after the typed answer');

await asks('an always-allowable permission', '/permalways');
await step('Mac: always allow', (s) => answer(s, null, { choice: 'allow_always' }));
await step('Mac: deny it after', (s) => answer(s, null, { choice: 'deny' }));
await flushed('after always allow');
truth('each answer reached the agent as its keys', (s) => said.get(s) === '1|3Green ish||2');

await asks('a permission, then the spinner', '/perm');
await step('the agent gets to work on the Mac', async (s) => { await type(s, '/spin\r'); await sleep(800); return { status: 200, body: null }; });
await step('phone: allow once after that', (s) => answer(s, phone(s), { choice: 'allow_once' }, { client: 'phone-1' }));
await step('the request was dropped for every device', async (s) => ({ status: 200, body: (await card(s)).pendingRequest ?? null }));

// Last: the phone's answers for the minute run out (answers to a stale request count too).
const limited = new Map<Side, unknown>();
await step('phone: answers past its minute', async (s) => {
  let last: any = null;
  for (let i = 0; i < 31 && last?.status !== 429; i++) last = await answer(s, phone(s), { choice: 'deny' }, { client: 'phone-1' });
  const { retryAfter, ...rest } = last?.body ?? {};
  limited.set(s, last?.status);
  return { status: last?.status, body: { ...rest, retryAfter: typeof retryAfter === 'number' && retryAfter >= 1 && retryAfter <= 60 } };
});
truth('the phone was held back', (s) => limited.get(s) === 429);
await step('the Mac still may', (s) => answer(s, null, { choice: 'deny' }));

// A central's interrupt and keys: this Mac's only.
for (const route of ['interrupt', 'keys']) {
  const post = (s: Side, bearer: string, session: string, o: { body?: unknown; raw?: string } = {}) =>
    ask(s, `/api/sessions/${session}/${route}`, { method: 'POST', bearer, ...o });
  await step(`browser: ${route}`, (s) => post(s, browser(s), s.vars.a, { body: { confirm: true, key: 'esc' } }));
  await step(`browser: ${route}, no body`, (s) => post(s, browser(s), s.vars.a));
  await step(`browser: ${route}, not JSON`, (s) => post(s, browser(s), s.vars.a, { raw: '{x' }));
  await step(`browser: ${route} the hidden session`, (s) => post(s, browser(s), s.vars.b, { body: { confirm: true } }));
  await step(`phone: ${route}`, (s) => post(s, phone(s), s.vars.a, { body: { confirm: true } }));
}
finish();
