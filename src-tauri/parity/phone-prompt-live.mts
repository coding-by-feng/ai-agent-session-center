// Phone prompts live (plan S5b part 2b), run by `AGENT_NAMED=1 SCRIPT=phone-prompt-live.mts mobile-live.sh`: on plain
// Node and the front door (LITEPLUS_AUTH=1), the Mac starts two fake claude sessions (running as a program named
// claude, so both servers see an agent in front) and shares one. A paired phone and a browser signed in from the home
// network send prompts: bad bodies, a bare picker, the hidden and an unknown session, no device id, a prompt that is
// taken, its key again and reused, a missing image, a slash command, an answer-first refusal and an interrupt, the
// Mac's own prompt; each key's state is read back, the typed prompts are checked in the terminal, and last the phone
// runs out of its prompts for the minute. Ids, times and paths are masked by side.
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
const send = (s: Side, id: string, bearer: string | null, body: unknown, client?: string) =>
  ask(s, `/api/sessions/${id}/prompt`, {
    method: 'POST',
    body,
    ...(bearer === null ? { local: true, cookie: true } : { bearer }),
    headers: client ? { 'x-aasc-client-id': client } : {},
  });
const stateOf = (s: Side, id: string, key: string, bearer: string | null) =>
  ask(s, `/api/sessions/${id}/prompt/${encodeURIComponent(key)}`, bearer === null ? { local: true, cookie: true } : { bearer });
/** The key's state once it is no longer pending (or after 20 s). */
async function settled(s: Side, id: string, key: string, bearer: string | null) {
  let r = await stateOf(s, id, key, bearer);
  for (let i = 0; i < 80 && r.body?.data?.state === 'pending'; i++) {
    await sleep(250);
    r = await stateOf(s, id, key, bearer);
  }
  return r;
}

// What is refused before anything is typed.
await step('phone: no body', (s) => send(s, s.vars.a, phone(s), undefined, 'phone-1'));
await step('phone: no key', (s) => send(s, s.vars.a, phone(s), { text: 'hello' }, 'phone-1'));
await step('phone: a short key and no text', (s) => send(s, s.vars.a, phone(s), { key: 'short' }, 'phone-1'));
await step('phone: a bad mode', (s) => send(s, s.vars.a, phone(s), { text: 'hi', mode: 'later', key: 'prompt-key-mode' }, 'phone-1'));
await step('phone: not JSON', (s) => ask(s, `/api/sessions/${s.vars.a}/prompt`, { method: 'POST', bearer: phone(s), raw: '{x', headers: { 'x-aasc-client-id': 'phone-1' } }));
await step('phone: a bare picker', (s) => send(s, s.vars.a, phone(s), { text: '/model', key: 'prompt-key-picker' }, 'phone-1'));
await step('phone: the hidden session', (s) => send(s, s.vars.b, phone(s), { text: 'hi', key: 'prompt-key-hidden' }, 'phone-1'));
await step('phone: an unknown session', (s) => send(s, 'no-such-session', phone(s), { text: 'hi', key: 'prompt-key-unknown' }, 'phone-1'));
await step('phone: a missing image', (s) => send(s, s.vars.a, phone(s), { text: 'look', images: ['queue-img-1-abc.png'], key: 'prompt-key-image' }, 'phone-1'));
await step('browser: no device id', (s) => send(s, s.vars.a, browser(s), { text: 'hi', key: 'prompt-key-noid' }));

// A prompt that is taken.
await step('phone: a prompt', (s) => send(s, s.vars.a, phone(s), { text: 'hello from the phone', key: 'prompt-key-0001' }, 'phone-1'));
await step('its state settles', (s) => settled(s, s.vars.a, 'prompt-key-0001', phone(s)));
await step('the same key and prompt again', (s) => send(s, s.vars.a, phone(s), { text: 'hello from the phone', key: 'prompt-key-0001' }, 'phone-1'));
await step('the same key, another prompt', (s) => send(s, s.vars.a, phone(s), { text: 'something else', key: 'prompt-key-0001' }, 'phone-1'));
await step('its state under another session', (s) => stateOf(s, s.vars.b, 'prompt-key-0001', null));
await step('an unknown key', (s) => stateOf(s, s.vars.a, 'prompt-key-none', phone(s)));
await step('a key of bad characters', (s) => stateOf(s, s.vars.a, 'bad key!', phone(s)));
await step('the phone now drives the session', async (s) => {
  const r = await ask(s, '/api/presence', { local: true, cookie: true });
  return { status: r.status, body: (r.body?.data?.controllers ?? []).map((c: any) => [c.sessionId, c.clientId]) };
});

// The browser, a slash command, then an answer-first refusal and an interrupt.
await step('browser: a prompt as itself', (s) => send(s, s.vars.a, browser(s), { text: 'hello from the browser', key: 'prompt-key-0002' }, 'browser-1'));
await step('its state settles', (s) => settled(s, s.vars.a, 'prompt-key-0002', browser(s)));
await step('browser: a slash command', (s) => send(s, s.vars.a, browser(s), { text: '/parity-check now', key: 'prompt-key-0003' }, 'browser-1'));
await step('its state settles', (s) => settled(s, s.vars.a, 'prompt-key-0003', browser(s)));
await sleep(3500);
await step('the Mac asks the agent a question', (s) => ask(s, `/api/terminals/${s.vars.ta}/write`, { method: 'POST', local: true, cookie: true, body: { data: '/perm\r' } }));
for (const s of sides) {
  for (let i = 0; i < 40 && (await sessions(s))[s.vars.a]?.status !== 'approval'; i++) await sleep(250);
}
await step('the agent waits for an answer', async (s) => ({ status: 200, body: (await sessions(s))[s.vars.a]?.status }));
await step('phone: a prompt now', (s) => send(s, s.vars.a, phone(s), { text: 'not yet', key: 'prompt-key-0004' }, 'phone-1'));
await step('phone: a prompt that interrupts', (s) => send(s, s.vars.a, phone(s), { text: 'after the stop', mode: 'interrupt', key: 'prompt-key-0005' }, 'phone-1'));
await step('its state settles', (s) => settled(s, s.vars.a, 'prompt-key-0005', phone(s)));

// The Mac's own prompts: refused while the question stands, taken on the other card.
await step('Mac: a prompt', (s) => send(s, s.vars.a, null, { text: 'hello from the Mac', key: 'prompt-key-0006' }));
await step('its key was never kept', (s) => stateOf(s, s.vars.a, 'prompt-key-0006', null));
await step('Mac: the hidden session', (s) => send(s, s.vars.b, null, { text: 'hello hidden', key: 'prompt-key-0007' }));
await step('its state settles', (s) => settled(s, s.vars.b, 'prompt-key-0007', null));

const seen = new Map<Side, string>();
await step('the terminals show what was typed', async (s) => {
  await sleep(500);
  const out = async (t: string) => Buffer.from((await ask(s, `/api/terminals/${t}/output`, { local: true, cookie: true })).body?.output ?? '', 'base64').toString();
  const [a, b] = [await out(s.vars.ta), await out(s.vars.tb)];
  const said = ['answering: hello from the phone', 'answering: hello from the browser', 'answering: /parity-check now', 'after the stop', 'answering: hello from the Mac', 'not yet']
    .map((t) => a.includes(t));
  seen.set(s, JSON.stringify(said) + b.includes('answering: hello hidden'));
  return { status: 200, body: { said, hidden: b.includes('answering: hello hidden') } };
});
// The interrupt's Esc did not end the question, so its prompt was stopped untyped.
truth('every taken prompt reached its terminal, the refused and stopped ones did not', (s) => seen.get(s) === JSON.stringify([true, true, true, false, false, false]) + 'true');

// Last: the phone's prompts for the minute run out (bad bodies count too).
const limited = new Map<Side, unknown>();
await step('phone: prompts past its minute', async (s) => {
  let last: any = null;
  for (let i = 0; i < 21 && last?.status !== 429; i++) last = await send(s, s.vars.a, phone(s), { key: 'short' }, 'phone-1');
  const { retryAfter, ...rest } = last?.body ?? {};
  limited.set(s, last?.status);
  return { status: last?.status, body: { ...rest, retryAfter: typeof retryAfter === 'number' && retryAfter >= 1 && retryAfter <= 60 } };
});
truth('the phone was held back', (s) => limited.get(s) === 429);
await step('the browser still may', (s) => send(s, s.vars.a, browser(s), { key: 'short' }, 'browser-1'));
finish();
