// Phone reads live (plan S5a), run by `SCRIPT=phone-reads-live.mts mobile-live.sh`: on plain Node and the front door
// (LITEPLUS_AUTH=1), two fake claude sessions are started from the Mac, given the same transcript (a Read of
// ~/.ssh/id_rsa, a `cat .env`, an Edit), and one is shared. A paired phone, then a browser signed in with the password
// from the home-network address, read the lists, the shared session's chat, transcript, changes and context, and try
// the hidden one, its terminal, the history and the Mac-only routes. Ids, times and paths are masked by side.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { type Side, STRONG, ask, finish, pairPhone, sides, sleep, step, truth } from './phone-harness.mts';

await pairPhone();

const sessions = async (s: Side) => (await ask(s, '/api/sessions', { local: true, cookie: true })).body ?? {};
async function launch(s: Side, title: string): Promise<{ id: string; terminal: string; transcript: string }> {
  const r = await ask(s, '/api/terminals', { method: 'POST', local: true, cookie: true, body: { workingDir: s.vars.work, command: 'claude', sessionTitle: title, forceNew: true } });
  const terminal = r.body?.terminalId ?? '';
  for (let i = 0; i < 80; i++) {
    const card = Object.values(await sessions(s)).find((c: any) => c.terminalId === terminal && c.status !== 'connecting') as any;
    if (card) return { id: card.sessionId, terminal, transcript: card.transcriptPath ?? '' };
    await sleep(250);
  }
  return { id: '', terminal, transcript: '' };
}

for (const s of sides) {
  const home = (await ask(s, '/api/folders?path=~', { bearer: s.vars.session })).body?.data?.home ?? '';
  s.vars.home = home;
  s.vars.work = `${home}/work/app`;
  mkdirSync(`${s.vars.work}/src`, { recursive: true });
  const [a, b] = [await launch(s, 'Shared'), await launch(s, 'Hidden')];
  Object.assign(s.vars, { a: a.id, ta: a.terminal, b: b.id, tb: b.terminal, transcriptA: a.transcript });
  const at = (n: number) => `2026-12-03T10:00:0${n}.000Z`;
  const use = (n: number, name: string, input: object) => ({ type: 'assistant', timestamp: at(n), uuid: `u${n}`, message: { role: 'assistant', id: `m${n}`, usage: { input_tokens: 100, output_tokens: 5 }, content: [{ type: 'tool_use', id: `t${n}`, name, input }] } });
  const result = (n: number, text: string) => ({ type: 'user', timestamp: at(n), uuid: `r${n}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: text }] } });
  const lines = [
    { type: 'user', timestamp: at(0), uuid: 'p0', message: { role: 'user', content: 'look around' } },
    use(1, 'Read', { file_path: `${home}/.ssh/id_rsa` }), result(1, 'PRIVATE KEY'),
    use(2, 'Bash', { command: 'cat .env' }), result(2, 'A=1'),
    use(3, 'Edit', { file_path: `${s.vars.work}/src/a.ts`, old_string: 'a', new_string: 'b' }), result(3, 'ok'),
    use(4, 'Edit', { file_path: `${s.vars.work}/.env`, old_string: 'A=1', new_string: 'A=2' }), result(4, 'ok'),
    { type: 'assistant', timestamp: at(5), uuid: 'd5', message: { role: 'assistant', id: 'm5', content: [{ type: 'text', text: 'done' }] } },
  ];
  if (a.transcript) {
    mkdirSync(dirname(a.transcript), { recursive: true });
    writeFileSync(a.transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  }
}
truth('both sessions started on each side', (s) => !!(s.vars.a && s.vars.b && s.vars.ta && s.vars.tb && s.vars.transcriptA));
for (const k of ['a', 'b']) await step(`queue for ${k}`, (s) => ask(s, `/api/sessions/${s.vars[k]}/queue`, { method: 'PUT', local: true, cookie: true, body: { items: [{ id: `q-${k}`, text: 'next' }] } }));
await step('share the first', (s) => ask(s, `/api/sessions/${s.vars.a}/remote-visible`, { method: 'PUT', local: true, cookie: true, body: { remoteVisible: true } }));

/** The visible part of a list: the ids it names, masked. */
const ids = (body: unknown) => JSON.stringify(body).match(/"(?:sessionId|terminalId)":"[^"]*"/g)?.sort() ?? [];
async function reads(who: string, as: (s: Side) => { bearer?: string; cookie?: boolean }) {
  const get = (s: Side, path: string) => ask(s, path, as(s));
  await step(`${who}: sessions`, async (s) => { const r = await get(s, '/api/sessions'); return { status: r.status, body: Object.keys(r.body ?? {}).sort() }; });
  await step(`${who}: terminals`, async (s) => { const r = await get(s, '/api/terminals'); return { status: r.status, body: ids(r.body) }; });
  await step(`${who}: queues`, async (s) => { const r = await get(s, '/api/queues'); return { status: r.status, body: ids(r.body) }; });
  await step(`${who}: presence`, async (s) => { const r = await get(s, '/api/presence'); return { status: r.status, body: ids(r.body) }; });
  await step(`${who}: known projects`, (s) => get(s, '/api/known-projects'));
  await step(`${who}: claude models`, async (s) => { const r = await get(s, '/api/claude/models'); return { status: r.status, body: Object.keys(r.body ?? {}) }; });
  for (const [what, path] of [['chat', 'chat'], ['transcript', 'transcript'], ['changes', 'changes'], ['changed file 0', 'changes/0'], ['changed file 1', 'changes/1'], ['context', 'context-breakdown'], ['source', 'source'], ['queue', 'queue'], ['subagent', 'subagents/agent-x/transcript']]) {
    await step(`${who}: shared ${what}`, (s) => get(s, `/api/sessions/${s.vars.a}/${path}`));
    await step(`${who}: hidden ${what}`, (s) => get(s, `/api/sessions/${s.vars.b}/${path}`));
  }
  await step(`${who}: hidden card`, (s) => get(s, `/api/sessions/${s.vars.b}`));
  await step(`${who}: unknown session`, (s) => get(s, '/api/sessions/nope/chat'));
  await step(`${who}: hidden terminal output`, (s) => get(s, `/api/terminals/${s.vars.tb}/output`));
  await step(`${who}: history list`, (s) => get(s, '/api/db/sessions'));
  await step(`${who}: shared history`, async (s) => { const r = await get(s, `/api/db/sessions/${s.vars.a}`); return { status: r.status }; });
  await step(`${who}: hidden history`, (s) => get(s, `/api/db/sessions/${s.vars.b}`));
  await step(`${who}: prompts of a hidden session`, (s) => get(s, `/api/db/prompts?session=${s.vars.b}`));
  await step(`${who}: search`, (s) => get(s, '/api/db/search?q=x'));
  await step(`${who}: daily review`, (s) => get(s, '/api/daily-review'));
  await step(`${who}: session history (Mac only)`, (s) => get(s, '/api/sessions/history'));
  await step(`${who}: disk`, (s) => get(s, `/api/sessions/${s.vars.a}/disk`));
}

await step('Mac: queues', async (s) => { const r = await ask(s, '/api/queues', { local: true, cookie: true }); return { status: r.status, body: ids(r.body) }; });
await reads('phone', (s) => ({ bearer: s.vars.session }));
await step('browser signs in from the home network', (s) => ask(s, '/api/auth/login', { method: 'POST', body: { password: STRONG } }), (s, r) => {
  s.vars.browser = /auth_token=([0-9a-f]+)/.exec(r.setCookie ?? '')?.[1] ?? r.body?.token ?? '';
});
truth('the browser has a session', (s) => s.vars.browser.length === 64);
await reads('browser', (s) => ({ bearer: s.vars.browser }));
// The Mac still sees everything.
await step('Mac: sessions', async (s) => ({ status: 200, body: Object.keys(await sessions(s)).length }));
await step('Mac: hidden chat', async (s) => { const r = await ask(s, `/api/sessions/${s.vars.b}/chat`, { local: true, cookie: true }); return { status: r.status }; });
const chats = await Promise.all(sides.map(async (s) => [
  JSON.stringify((await ask(s, `/api/sessions/${s.vars.a}/chat`, { bearer: s.vars.session })).body),
  JSON.stringify((await ask(s, `/api/sessions/${s.vars.a}/chat`, { bearer: s.vars.browser })).body),
]));
truth('the phone sees the secret call hidden', (s) => chats[sides.indexOf(s)][0].includes('Hidden on phones') && !chats[sides.indexOf(s)][0].includes('PRIVATE KEY'));
truth('the browser sees it as the Mac does', (s) => chats[sides.indexOf(s)][1].includes('PRIVATE KEY'));
finish();
