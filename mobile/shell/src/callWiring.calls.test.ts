// callWiring.calls.test.ts — several calls on one phone (Dec 24 2026), against a Mac that keeps them as the server does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCallWiring, PROGRESS_POLL_MS, RESUME_FAILED_MESSAGE, SPOKEN_PAUSE_HOLD_MS, type CallHost } from './callWiring.js';
import type { HttpRequest } from './http.js';
import type { CallAudio, CallBubble, CallLayer, CallSocket } from './native.js';
import type { SavedMac } from './savedMacs.js';
import type { Screen } from './ui/screen.js';

const mac = { id: 'm1', name: 'Mac mini' } as SavedMac;
const ORIGIN = 'http://mac:3334';
const api = { id: 's1', title: 'API tests' };
const build = { id: 's2', title: 'Build fix' };

class Socket implements CallSocket {
  sent: Array<{ t: string }> = [];
  closed = false;
  private message: (text: string) => void = () => {};
  private gone: (code: number) => void = () => {};
  send(text: string): void { this.sent.push(JSON.parse(text)); }
  close(): void { this.closed = true; }
  onOpen(l: () => void): void { queueMicrotask(l); }
  onMessage(l: (text: string) => void): void { this.message = l; }
  onClose(l: (code: number) => void): void { this.gone = l; }
  frame(f: unknown): void { this.message(JSON.stringify(f)); }
  drop(): void { this.gone(1006); }
}

interface MacCall { callId: string; sessionId: string | null; paused: boolean; waiting: 'approval' | 'input' | null }

function setup(over: { lists?: boolean; refuse?: () => boolean; holdStart?: Promise<void>; expired?: () => boolean; signIn?: () => boolean } = {}) {
  let screen: Screen = { name: 'macs', notice: null };
  let clock = 1_000;
  let macCalls: MacCall[] = [];
  let ids = 0;
  let resumeStatus = 200;
  let control: 'pause' | undefined;
  const requests: HttpRequest[] = [];
  const sockets: Socket[] = [];
  const track = { enabled: true, readyState: 'live', stop: vi.fn() };
  const captures: Array<{ on: boolean; say: () => void }> = [];
  const shown: string[] = [];
  const bubbles: CallBubble[] = [];
  let expand: (url: string | null, asked: string | null) => void = () => {};
  const audio = { start: vi.fn(async () => true), stop: vi.fn(), interrupt: (_b: boolean) => {}, end: () => {} };
  const layer: CallLayer = {
    show: async (url, b) => { shown.push(url); bubbles.push(b); return true; },
    hide: async () => shown.at(-1) ?? null,
    close: vi.fn(async () => shown.at(-1) ?? null),
    bubble: (b) => void bubbles.push(b),
    onExpand: (l) => { expand = l; },
  };

  async function answer(req: HttpRequest): Promise<{ status: number; data: unknown }> {
    const path = req.url.slice(ORIGIN.length);
    if (over.expired?.() && req.headers?.Authorization === 'Bearer t') return { status: 401, data: {} };
    if (path === '/api/voice/call') {
      if (over.holdStart && ids > 0) await over.holdStart;
      if (over.refuse?.()) return { status: 409, data: { error: 'Share this session first.' } };
      ids += 1;
      const callId = `c${ids}`;
      macCalls = [...macCalls.map((c) => ({ ...c, paused: true })), { callId, sessionId: (req.body as { sessionId?: string }).sessionId ?? null, paused: false, waiting: null }];
      return { status: 201, data: { data: { callId, ticket: 'tk', audioPath: `/api/voice/call/${callId}/audio` } } };
    }
    if (path === '/api/voice/active-calls') {
      if (over.lists === false) return { status: 404, data: {} };
      return { status: 200, data: { data: { calls: macCalls.map((c) => ({
        callId: c.callId, startedAt: 0, target: c.sessionId ? { sessionId: c.sessionId, title: 'x' } : null,
        paused: c.paused, pausedAt: c.paused ? 0 : null, pausedForMs: c.paused ? 0 : null, live: !c.paused, waiting: c.waiting,
      })) } } };
    }
    if (path.endsWith('/progress')) {
      const data = { central: null, tasks: [], replies: [], pending: [], control };
      control = undefined;
      return { status: 200, data: { data } };
    }
    const id = path.split('/')[4];
    if (path.endsWith('/end')) macCalls = macCalls.filter((c) => c.callId !== id);
    if (path.endsWith('/pause')) {
      const { paused } = req.body as { paused: boolean };
      if (over.lists === false) return { status: 404, data: {} };
      if (!paused && resumeStatus !== 200) return { status: resumeStatus, data: {} };
      macCalls = macCalls.map((c) => (c.callId === id ? { ...c, paused } : paused ? c : { ...c, paused: true }));
    }
    return { status: 200, data: {} };
  }

  const host: CallHost = {
    requester: { request: async (req) => { requests.push(req); return answer(req); } },
    macs: () => [mac],
    setMacs: vi.fn(),
    openLine: async () => (over.signIn?.() === false
      ? { ok: false, message: 'off' }
      : { ok: true, line: { origin: ORIGIN, token: over.expired?.() ? 't2' : 't' } }),
    screen: () => screen,
    show: (next) => { screen = next; },
    update: (patch) => { screen = { ...screen, ...patch } as Screen; },
    backToMac: vi.fn(),
    rtcEnv: () => ({
      getMicrophone,
      capture: (_s, onChunk) => {
        const c = { on: true, say: () => onChunk('AAAA') };
        captures.push(c);
        return { stop: () => { c.on = false; } };
      },
      createPlayer: () => ({ play: () => {}, clear: () => {}, setSilent: () => {}, stop: () => {} }),
      openSocket: () => { const s = new Socket(); sockets.push(s); return s; },
    }),
    now: () => clock,
    layer,
    audio: { start: audio.start, stop: audio.stop, onInterruption: (l) => { audio.interrupt = l; }, onEnd: (l) => { audio.end = l; } } satisfies CallAudio,
    setCookie: async () => undefined,
  };
  const getMicrophone = vi.fn(async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }));
  const wiring = createCallWiring(host);
  return {
    wiring, host, requests, sockets, track, captures, shown, bubbles, audio, layer, getMicrophone,
    screen: () => screen as Extract<Screen, { name: 'call' }>,
    rows: () => (screen as Extract<Screen, { name: 'call' }>).calls.map((c) => [c.title, c.text, c.current]),
    key: (title: string) => (screen as Extract<Screen, { name: 'call' }>).calls.find((c) => c.title === title)?.key ?? '',
    pass: async (ms: number) => { for (let at = 0; at < ms; at += 500) { clock += 500; await vi.advanceTimersByTimeAsync(500); } },
    flush: () => vi.advanceTimersByTimeAsync(0),
    mac: {
      calls: () => macCalls,
      set: (callId: string, p: Partial<MacCall>) => { macCalls = macCalls.map((c) => (c.callId === callId ? { ...c, ...p } : c)); },
      forget: (callId: string) => { macCalls = macCalls.filter((c) => c.callId !== callId); },
      failResume: (status: number) => { resumeStatus = status; },
      hearPause: () => { control = 'pause'; },
    },
    ask: (session: { id: string; title: string }) => expand(`${ORIGIN}/sessions`, `capacitor://localhost/?call=1&back=%2F&session=${session.id}&title=${encodeURIComponent(session.title)}`),
    sentPauses: () => requests.filter((r) => r.url.endsWith('/pause')).map((r) => [r.url.split('/').at(-2), (r.body as { paused: boolean }).paused]),
  };
}

describe('several calls on one phone (Dec 24 2026)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function two(over: Parameters<typeof setup>[0] = {}) {
    const t = setup(over);
    await t.wiring.start(mac, '/', api);
    await t.wiring.start(mac, '/', build);
    await t.flush();
    return t;
  }

  it('a second call pauses the first and lists both, the live one first', async () => {
    const t = await two();
    expect(t.rows()).toEqual([['Build fix', 'Live · 0:00', true], ['API tests', 'Paused', false]]);
    expect(t.sockets.map((s) => s.closed)).toEqual([false, false]);
    await t.pass(4 * 60_000);
    expect(t.rows()).toEqual([['Build fix', 'Live · 4:00', true], ['API tests', 'Paused 4 min', false]]);
    expect(t.mac.calls().map((c) => c.paused)).toEqual([true, false]);
  });

  it('only the live call hears the microphone, and all share one', async () => {
    const t = await two();
    for (const c of t.captures) if (c.on) c.say();
    expect(t.sockets.map((s) => s.sent.filter((f) => f.t === 'a').length)).toEqual([0, 1]);
    expect(t.getMicrophone).toHaveBeenCalledTimes(1);
    expect(t.track.enabled).toBe(true);
    t.wiring.actions.endCall();
    expect(t.track.stop).not.toHaveBeenCalled();
    t.wiring.actions.endCall();
    expect(t.track.stop).toHaveBeenCalledTimes(1);
    expect(t.audio.start).toHaveBeenCalledTimes(1);
    expect(t.audio.stop).toHaveBeenCalledTimes(1);
  });

  it('Resume switches: that call comes on screen with its own transcript, the other pauses', async () => {
    const t = await two();
    t.sockets[0].frame({ t: 'tr', role: 'aasc', delta: 'Eleven pass.' });
    t.sockets[1].frame({ t: 'tr', role: 'aasc', delta: 'Building.' });
    expect(t.screen().lines).toEqual([{ role: 'aasc', text: 'Building.' }]);
    t.wiring.actions.switchCall(t.key('API tests'));
    await t.flush();
    expect(t.screen()).toMatchObject({ session: api, paused: false, lines: [{ role: 'aasc', text: 'Eleven pass.' }] });
    expect(t.rows().map((r) => [r[0], r[2]])).toEqual([['API tests', true], ['Build fix', false]]);
    expect(t.sentPauses()).toEqual([['c1', false]]);
    expect(t.mac.calls().map((c) => c.paused)).toEqual([false, true]);
  });

  it('End call goes to the other call, still paused; the last End returns to the Mac page', async () => {
    const t = await two();
    t.wiring.actions.endCall();
    await t.flush();
    expect(t.screen()).toMatchObject({ session: api, paused: true, phase: 'live' });
    expect(t.host.backToMac).not.toHaveBeenCalled();
    t.wiring.actions.endCall();
    await t.flush();
    expect(t.host.backToMac).toHaveBeenCalledWith(mac, '/');
    expect(t.mac.calls()).toEqual([]);
  });

  it('a call asked for on the page over the call starts beside it, and Minimize goes back to that page', async () => {
    const t = setup();
    await t.wiring.start(mac, '/', api);
    t.wiring.actions.toggleMinimize();
    await t.flush();
    t.ask(build);
    await t.flush();
    expect(t.screen()).toMatchObject({ session: build, minimized: false, phase: 'live' });
    expect(t.rows()).toHaveLength(2);
    t.wiring.actions.toggleMinimize();
    await t.flush();
    expect(t.shown.at(-1)).toBe(`${ORIGIN}/sessions`);
  });

  it('a refused second call gives the first one its microphone back, and Back goes to it', async () => {
    let refuse = false;
    const t = setup({ refuse: () => refuse });
    await t.wiring.start(mac, '/', api);
    refuse = true;
    await t.wiring.start(mac, '/', build);
    await t.flush();
    expect(t.screen()).toMatchObject({ session: build, phase: 'failed', message: 'Share this session first.' });
    expect(t.rows()).toEqual([['API tests', 'Live · 0:00', false]]);
    expect(t.track.enabled).toBe(true);
    t.wiring.actions.endCall();
    expect(t.screen()).toMatchObject({ session: api, phase: 'live', paused: false });
  });

  it('ending a call that is still starting leaves the other paused, here and on the Mac', async () => {
    let go: () => void = () => {};
    const t = setup({ holdStart: new Promise<void>((r) => { go = r; }) });
    await t.wiring.start(mac, '/', api);
    const second = t.wiring.start(mac, '/', build);
    await t.flush();
    t.wiring.actions.switchCall(t.key('API tests')); // not while the other is starting
    expect(t.screen().session).toEqual(build);
    t.wiring.actions.endCall();
    expect(t.screen()).toMatchObject({ session: api, paused: true });
    go();
    await second;
    await t.flush();
    expect(t.mac.calls()).toEqual([expect.objectContaining({ callId: 'c1', paused: true })]);
  });

  it('shows what a paused call waits on; Handle opens that session while the live call goes on', async () => {
    const t = await two();
    t.mac.set('c1', { waiting: 'approval' });
    await t.pass(PROGRESS_POLL_MS);
    expect(t.screen().calls[1]).toMatchObject({ title: 'API tests', text: 'Needs your OK', canHandle: true });
    t.wiring.actions.handleCall(t.key('API tests'));
    await t.flush();
    expect(t.shown.at(-1)).toBe(`${ORIGIN}/?session=s1&tab=terminal`);
    expect(t.screen()).toMatchObject({ minimized: true, session: build, paused: false });
    await t.pass(PROGRESS_POLL_MS);
    expect(t.bubbles.at(-1)).toMatchObject({ state: 'live', alert: true });
  });

  it('follows the Mac: a call paused there pauses here, one that ended there goes', async () => {
    const t = await two();
    await t.pass(PROGRESS_POLL_MS);
    t.mac.set('c2', { paused: true });
    await t.pass(PROGRESS_POLL_MS);
    expect(t.screen().paused).toBe(true);
    expect(t.track.enabled).toBe(false);
    t.mac.forget('c1');
    await t.pass(PROGRESS_POLL_MS);
    expect(t.rows()).toHaveLength(1);
  });

  it('never opens the microphone on the Mac’s word: it asks for the pause again', async () => {
    const t = await two();
    await t.pass(PROGRESS_POLL_MS);
    t.mac.set('c1', { paused: false });
    await t.pass(PROGRESS_POLL_MS);
    expect(t.rows()[1]).toEqual(['API tests', 'Paused', false]);
    expect(t.mac.calls()[0].paused).toBe(true);
  });

  it('a spoken pause is left to the Mac for its grace', async () => {
    const t = setup();
    await t.wiring.start(mac, '/', api);
    t.mac.hearPause();
    await t.pass(PROGRESS_POLL_MS);
    expect(t.screen().paused).toBe(true);
    await t.pass(SPOKEN_PAUSE_HOLD_MS - PROGRESS_POLL_MS);
    expect(t.sentPauses()).toEqual([]);
    await t.pass(PROGRESS_POLL_MS * 2);
    expect(t.sentPauses()[0]).toEqual(['c1', true]);
  });

  it('says so when a paused call could not come back', async () => {
    const t = await two();
    await t.pass(PROGRESS_POLL_MS);
    t.mac.failResume(502);
    t.wiring.actions.switchCall(t.key('API tests'));
    await t.flush();
    expect(t.screen()).toMatchObject({ session: api, phase: 'ended', message: RESUME_FAILED_MESSAGE });
    expect(t.rows()).toEqual([['Build fix', 'Paused', false]]);
  });

  it('a paused call that drops leaves the list; the live one is untouched', async () => {
    const t = await two();
    t.sockets[0].drop();
    expect(t.rows()).toEqual([['Build fix', 'Live · 0:00', true]]);
    expect(t.screen().phase).toBe('live');
  });

  it('works with an older Mac that has no list and ends the first call itself', async () => {
    const t = setup({ lists: false });
    await t.wiring.start(mac, '/', api);
    t.wiring.actions.togglePause();
    await t.pass(PROGRESS_POLL_MS * 2);
    expect(t.screen()).toMatchObject({ phase: 'live', paused: true }); // its 404 for /pause is not an ended call
    await t.wiring.start(mac, '/', build);
    t.sockets[0].frame({ t: 'closed', reason: 'ended' });
    expect(t.rows()).toEqual([['Build fix', 'Live · 0:00', true]]);
  });

  it('signs in again when a call outlives its sign-in, and resumes it on the Mac', async () => {
    let expired = false;
    const t = await two({ expired: () => expired });
    expired = true;
    t.wiring.actions.switchCall(t.key('API tests'));
    await t.flush();
    expect(t.mac.calls().map((c) => [c.callId, c.paused])).toEqual([['c1', false], ['c2', true]]);
    await t.pass(PROGRESS_POLL_MS * 3);
    expect(t.screen()).toMatchObject({ phase: 'live', paused: false });
  });

  it('goes back to paused, mic shut, when it can’t sign in again', async () => {
    let expired = false;
    const t = await two({ expired: () => expired, signIn: () => !expired });
    expired = true;
    t.wiring.actions.switchCall(t.key('API tests'));
    await t.flush();
    expect(t.screen()).toMatchObject({ phase: 'live', paused: true });
    expect(t.captures.some((c) => c.on)).toBe(false);
  });

  it('the notification’s End ends the call being spoken, not another call’s page', async () => {
    let refuse = false;
    const t = setup({ refuse: () => refuse });
    await t.wiring.start(mac, '/', api);
    refuse = true;
    await t.wiring.start(mac, '/', build);
    await t.flush();
    expect(t.screen().phase).toBe('failed');
    t.audio.end();
    await t.flush();
    expect(t.mac.calls()).toEqual([]);
    expect(t.captures.some((c) => c.on)).toBe(false);
  });

  it('a phone call pauses the live one, and the notification’s End ends the one on screen', async () => {
    const t = await two();
    t.audio.interrupt(true);
    await t.flush();
    expect(t.sentPauses()).toEqual([['c2', true]]);
    t.audio.end();
    await t.flush();
    expect(t.mac.calls().map((c) => c.callId)).toEqual(['c1']);
  });
});
