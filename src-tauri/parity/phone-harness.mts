// Shared by the phone live checks (mobile-live.mts, phone-reads-live.mts): the two servers (plain Node and the front
// door with LITEPLUS_AUTH=1), one request to either from 127.0.0.1 or the home-network address, masking of random
// values, and the step/truth/knownDiff tally.
import { randomBytes } from 'node:crypto';
export const { NODE, RUST, LAN, ROOT } = process.env as Record<string, string>;
export const P = await import(`${ROOT}/server/mobile/deviceProofs.ts`);
export const STRONG = 'Correct-horse-9!battery';
export const NEWER = 'Another-horse-7!staple';

export type Side = { port: string; cookie: string; vars: Record<string, string>; pin: string | null; link: string };
export const sides: Side[] = [NODE, RUST].map((port) => ({ port, cookie: '', vars: {}, pin: null, link: '' }));
export const tally = { bad: 0, checks: 0, known: 0 };

/** One request: to 127.0.0.1 (`local`) or the home-network address; JSON in, status/body/cookie out. */
export async function ask(side: Side, path: string, o: { method?: string; body?: unknown; raw?: string; type?: string; local?: boolean; headers?: Record<string, string>; cookie?: boolean; bearer?: string } = {}) {
  const host = o.local ? '127.0.0.1' : LAN;
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.body !== undefined || o.raw !== undefined) headers['content-type'] = o.type ?? 'application/json';
  if (o.cookie && side.cookie) headers.cookie = `auth_token=${side.cookie}`;
  if (o.bearer) headers.authorization = `Bearer ${o.bearer}`;
  const res = await fetch(`http://${host}:${side.port}${path}`, {
    method: o.method ?? 'GET',
    headers,
    body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
  });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, body, setCookie: res.headers.get('set-cookie') };
}

/** Random values out, by the name each first appeared under on that side. */
export function mask(side: Side, v: unknown): unknown {
  let text = JSON.stringify(v);
  for (const [name, value] of Object.entries(side.vars)) if (value) text = text.split(value).join(`<${name}>`);
  text = text
    .replace(/"port":\d+/g, '"port":0')
    .replace(/"codeRef":"[0-9a-f]{32}"/g, '"codeRef":"<a ref>"')
    .replace(/"confirmCode":"\d{6}"/g, '"confirmCode":"<a confirm code>"')
    .replace(/\b[A-HJ-NP-Z2-9]{10}\b/g, '<a code>')
    .replace(new RegExp(`\\b${side.port}\\b`, 'g'), '<port>')
    .replace(/"(expiresAt|createdAt|approvedAt|lastSeenAt|retryAfter|updatedAt)":\d+(\.\d+)?/g, '"$1":0')
    .replace(/\b[0-9a-f]{64}\b/g, '<hex64>');
  // A chat entry's key is a byte offset into the transcript, whose paths differ in length between the sides.
  text = text.replace(/"key":"\d+:\d+"/g, '"key":"<offset>"');
  // A page cursor names the file (its device and number) and an offset.
  text = text.replace(/"(before|after)":"[0-9a-z]+-[0-9a-z]+:\d+"/g, '"$1":"<cursor>"');
  if (side.pin) text = text.split(side.pin).join('<pin>');
  return JSON.parse(text);
}

export function same(what: string, v: unknown[]) {
  tally.checks++;
  const [a, b] = v.map((x, i) => JSON.stringify(mask(sides[i], x)));
  if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 300)}`);
  if (a !== b) {
    tally.bad++;
    let at = 0;
    while (at < a.length && a[at] === b[at]) at++;
    const from = Math.max(0, at - 200);
    console.log(`DIFFER ${what} (at ${at})\n node …${a.slice(from, at + 400)}\n rust …${b.slice(from, at + 400)}`);
  }
}

/** The same step on both sides; `keep` names the values to remember from each side's answer. */
export async function step(what: string, f: (s: Side) => Promise<any>, keep?: (s: Side, r: any) => void) {
  const got = await Promise.all(sides.map(async (s) => { const r = await f(s); keep?.(s, r); return r; }));
  // Express's error page: the stack in development, "Bad Request" packaged; the front door sends the packaged one.
  const page = (b: unknown) => (typeof b === 'string' && b.startsWith('<!DOCTYPE html>') ? '<an error page>' : b);
  same(what, got.map((r) => ({ status: r.status, body: page(r.body), cookie: r.setCookie?.replace(/auth_token=[0-9a-f]+/, 'auth_token=<t>') ?? null })));
  return got;
}

/** A difference the plan chose (left-out features): shown, not counted. */
export async function knownDiff(what: string, f: (s: Side) => Promise<any>) {
  const got = await Promise.all(sides.map(f));
  tally.known++;
  console.log(`KNOWN ${what}\n node ${JSON.stringify(mask(sides[0], { status: got[0].status, body: got[0].body })).slice(0, 300)}\n rust ${JSON.stringify(mask(sides[1], { status: got[1].status, body: got[1].body })).slice(0, 300)}`);
}

export function truth(what: string, f: (s: Side) => boolean) {
  same(what, sides.map(f));
  if (!f(sides[0])) { tally.bad++; console.log(`FALSE on both? ${what}`); }
}

export const hex = () => randomBytes(32).toString('hex');

/** The closing line and exit code. */
export function finish(): never {
  const { bad, checks, known } = tally;
  console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match (${known} known differences shown)`);
  process.exit(bad ? 1 : 0);
}

/** Password set, a code made, the phone paired, allowed and signed in: `s.cookie` is the desktop's session, `s.vars.session`
 *  the phone's (both checked to match on the way). */
export async function pairPhone(): Promise<void> {
  await step('set the password', (s) => ask(s, '/api/auth/password', { method: 'POST', body: { password: STRONG }, local: true }), (s, r) => {
    s.cookie = /auth_token=([0-9a-f]+)/.exec(r.setCookie ?? '')?.[1] ?? '';
  });
  await step('pairing code', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', local: true, cookie: true }), (s, r) => { s.vars.code = r.body?.data?.code; });
  await step('pair', (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: { code: s.vars.code, label: 'Phone', platform: 'ios' } }), (s, r) => {
    s.vars.device = r.body?.data?.deviceId;
    s.vars.token = r.body?.data?.deviceToken;
  });
  await step('allow', (s) => ask(s, `/api/mobile/devices/${s.vars.device}/approve`, { method: 'POST', local: true, cookie: true }));
  await step('challenge', (s) => ask(s, '/api/mobile/challenge', { method: 'POST', body: { deviceId: s.vars.device } }), (s, r) => { s.vars.nonce = r.body?.data?.nonce; });
  await step('phone session', (s) => ask(s, '/api/mobile/session', { method: 'POST', body: { deviceId: s.vars.device, nonce: s.vars.nonce, proof: P.proofForToken(s.vars.token, s.vars.nonce) } }), (s, r) => {
    s.vars.session = r.body?.data?.token ?? '';
  });
  truth('the phone is signed in', (s) => s.vars.session.length === 64 && s.cookie.length === 64);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The Mac's card list. */
export const sessions = async (s: Side): Promise<Record<string, any>> => (await ask(s, '/api/sessions', { local: true, cookie: true })).body ?? {};

/** A fake claude started from the Mac in `s.vars.work`, once its card is past connecting. */
export async function launch(s: Side, title: string): Promise<{ id: string; terminal: string; transcript: string }> {
  const r = await ask(s, '/api/terminals', { method: 'POST', local: true, cookie: true, body: { workingDir: s.vars.work, command: 'claude', sessionTitle: title, forceNew: true } });
  const terminal = r.body?.terminalId ?? '';
  for (let i = 0; i < 80; i++) {
    const card = Object.values(await sessions(s)).find((c: any) => c.terminalId === terminal && c.status !== 'connecting') as any;
    if (card) return { id: card.sessionId, terminal, transcript: card.transcriptPath ?? '' };
    await sleep(250);
  }
  return { id: '', terminal, transcript: '' };
}
