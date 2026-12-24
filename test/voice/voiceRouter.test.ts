import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CALL_STARTS_PER_MINUTE, createVoiceRouter, type VoiceRouterDeps } from '../../server/voice/voiceRouter.js';
import { CallBusyError, SwitchTimeoutError } from '../../server/voice/callManager.js';
import { LiveApiError } from '../../server/voice/liveApi.js';

const KEY = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123';
const GKEY = 'AIzaSyabcdefghijklmnopqrstuvwxyz4567';

type Res = { status: number; body: any };
/** A small stand-in for supertest: one listen per request, closed after it. */
function request(a: express.Express) {
  const go = async (method: string, path: string, body?: unknown): Promise<Res> => {
    const server = http.createServer(a);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  };
  return {
    get: (path: string) => go('GET', path),
    post: (path: string) => ({ send: (b: unknown) => go('POST', path, b), then: (f: (r: Res) => unknown, g?: (e: unknown) => unknown) => go('POST', path).then(f, g) }),
    put: (path: string) => ({ send: (b: unknown) => go('PUT', path, b) }),
  };
}

function app(over: Partial<VoiceRouterDeps> = {}, local = true) {
  let settings = { apiKey: KEY as string | null, geminiApiKey: GKEY as string | null, voice: 'Kore', brainCentralId: null as string | null };
  const deps: VoiceRouterDeps = {
    isLocal: () => local,
    callerKey: () => (local ? '' : 'lineage-phone'),
    settings: () => settings,
    saveSettings: vi.fn((patch) => { settings = { ...settings, ...patch }; return settings; }),
    brain: () => ({ state: 'ready', centralId: 'c1', title: 'Voice', shared: true }),
    startCall: vi.fn(async () => ({ callId: 'call-1', ticket: 'tk-1' })),
    endCall: vi.fn(() => true),
    calls: () => [],
    transcribe: vi.fn(async () => ''),
    ...over,
  };
  const a = express();
  a.use(express.json());
  a.use('/api', createVoiceRouter(deps));
  return { a, deps };
}

describe('voice routes', () => {
  it('GET /voice/status says whether a call can start, without the key', async () => {
    const { a } = app();
    const res = await request(a).get('/api/voice/status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: { configured: true, voice: 'Kore', brain: { state: 'ready', centralId: 'c1', title: 'Voice', shared: true }, call: null },
    });
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(JSON.stringify(res.body)).not.toContain(GKEY);
  });

  it('GET /voice/status hides an unshared central from a remote device', async () => {
    const { a } = app({ brain: () => ({ state: 'ready', centralId: 'c1', title: 'Voice', shared: false }) }, false);
    const res = await request(a).get('/api/voice/status');
    expect(res.body.data.brain).toEqual({ state: 'ready', centralId: null, title: null, shared: false });
  });

  // Dec 20 2026: Gemini Live, relayed by this Mac: the answer is a one-time ticket for the call's audio socket.
  it('POST /voice/call starts a Gemini call and answers its id, audio ticket and audio path', async () => {
    const { a, deps } = app();
    const res = await request(a).post('/api/voice/call').send({ audio: 'pcm16' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true, data: { callId: 'call-1', ticket: 'tk-1', audioPath: '/api/voice/call/call-1/audio' } });
    expect(deps.startCall).toHaveBeenCalledWith({ owner: { isLocal: true, key: '' }, target: null });
  });

  it('refuses a body without the audio format, or with anything extra', async () => {
    const { a } = app();
    expect((await request(a).post('/api/voice/call').send({})).status).toBe(400);
    expect((await request(a).post('/api/voice/call').send({ audio: 'opus' })).status).toBe(400);
    expect((await request(a).post('/api/voice/call').send({ audio: 'pcm16', extra: 1 })).status).toBe(400);
  });

  it('tells an app from before Gemini (it sends a WebRTC offer) to update', async () => {
    const { a, deps } = app();
    const res = await request(a).post('/api/voice/call').send({ sdp: 'v=0 offer' });
    expect(res.status).toBe(426);
    expect(res.body).toMatchObject({ success: false, code: 'update_app' });
    expect(res.body.error).toMatch(/Update the AASC app/);
    expect(deps.startCall).not.toHaveBeenCalled();
  });

  it('refuses a call with no Gemini key, naming the fix; the OpenAI key alone is not enough', async () => {
    const { a } = app({ settings: () => ({ apiKey: KEY, geminiApiKey: null, voice: 'Kore', brainCentralId: null }) as never });
    const res = await request(a).post('/api/voice/call').send({ audio: 'pcm16' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ success: false, code: 'no_key' });
    expect(res.body.error).toMatch(/Gemini API key/);
  });

  it('refuses a call when the Voice central is not ready', async () => {
    const { a } = app({ brain: () => ({ state: 'no_central', centralId: null, title: null, shared: false }) });
    const res = await request(a).post('/api/voice/call').send({ audio: 'pcm16' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('no_central');
  });

  it('refuses a phone call when the Voice central is not shared with remote devices', async () => {
    const { a } = app({ brain: () => ({ state: 'ready', centralId: 'c1', title: 'Voice', shared: false }) }, false);
    const res = await request(a).post('/api/voice/call').send({ audio: 'pcm16' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_shared');
  });

  it('POST /voice/call with a sessionId calls that session, needing no Voice central (Dec 2 2026)', async () => {
    const sessionTarget = vi.fn(() => ({ ok: true as const, target: { sessionId: 's-kts', title: 'KTS' } }));
    const { a, deps } = app({ brain: () => ({ state: 'no_central', centralId: null, title: null, shared: false }), sessionTarget });
    const res = await request(a).post('/api/voice/call').send({ audio: 'pcm16', sessionId: 's-kts' });
    expect(res.status).toBe(201);
    expect(sessionTarget).toHaveBeenCalledWith('s-kts', { isLocal: true, key: '' });
    expect(deps.startCall).toHaveBeenCalledWith({ owner: { isLocal: true, key: '' }, target: { sessionId: 's-kts', title: 'KTS' } });
  });

  it('refuses a session call the session check refuses, and on a server without session calls', async () => {
    const { a, deps } = app({
      sessionTarget: () => ({ ok: false, status: 404, code: 'not_found', error: 'That session is not here.' }),
    }, false);
    const res = await request(a).post('/api/voice/call').send({ audio: 'pcm16', sessionId: 'hidden' });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false, code: 'not_found' });
    expect(deps.startCall).not.toHaveBeenCalled();
    const bare = app();
    expect((await request(bare.a).post('/api/voice/call').send({ audio: 'pcm16', sessionId: 's' })).status).toBe(404);
  });

  it('turns a Gemini failure into a plain reason', async () => {
    const { a } = app({ startCall: vi.fn(async () => { throw new LiveApiError('access', 403, 'no access'); }) });
    const res = await request(a).post('/api/voice/call').send({ audio: 'pcm16' });
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ success: false, code: 'access' });
    expect(res.body.error).toMatch(/Gemini Live/);
  });

  it('POST /voice/call/:id/end ends that call, 404 for another', async () => {
    const { a } = app({ endCall: vi.fn((id: string) => id === 'call-1') });
    expect((await request(a).post('/api/voice/call/call-1/end')).status).toBe(200);
    expect((await request(a).post('/api/voice/call/other/end')).status).toBe(404);
  });

  it("a phone's start and end carry its sign-in, so only it (or this Mac) can end its call", async () => {
    const { a, deps } = app({}, false);
    await request(a).post('/api/voice/call').send({ audio: 'pcm16' });
    expect(deps.startCall).toHaveBeenCalledWith({ owner: { isLocal: false, key: 'lineage-phone' }, target: null });
    await request(a).post('/api/voice/call/call-1/end');
    expect(deps.endCall).toHaveBeenCalledWith('call-1', { isLocal: false, key: 'lineage-phone' });
  });

  it('GET /voice/call/:id/progress answers the call’s progress to the device that may control it, else 404 (Nov 22 2026)', async () => {
    const view = { central: { title: 'Voice', state: 'working', step: 'Checking your sessions', elapsedMs: 5 }, tasks: [], replies: [] };
    const callProgress = vi.fn((id: string) => (id === 'call-1' ? view : null));
    const { a } = app({ callProgress }, false);
    const res = await request(a).get('/api/voice/call/call-1/progress');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: view });
    expect(callProgress).toHaveBeenCalledWith('call-1', { isLocal: false, key: 'lineage-phone' });
    expect((await request(a).get('/api/voice/call/other/progress')).status).toBe(404);
  });

  it('GET /voice/call/:id/progress is 404 on a server without progress', async () => {
    const { a } = app();
    expect((await request(a).get('/api/voice/call/call-1/progress')).status).toBe(404);
  });

  it('GET /voice/status shows a call id only to the device that may end it', async () => {
    const call = { callId: 'call-9', startedAt: 5, owner: { isLocal: false, key: 'lineage-mine' }, target: null, paused: false, pausedAt: null, live: true };
    const other = app({ calls: () => [call] }, false);
    expect((await request(other.a).get('/api/voice/status')).body.data.call).toEqual({ callId: null, startedAt: 5, mine: false, paused: false });
    const mine = app({ calls: () => [call], callerKey: () => 'lineage-mine' }, false);
    expect((await request(mine.a).get('/api/voice/status')).body.data.call).toEqual({ callId: 'call-9', startedAt: 5, mine: true, paused: false });
    const mac = app({ calls: () => [call] });
    expect((await request(mac.a).get('/api/voice/status')).body.data.call).toMatchObject({ callId: 'call-9' });
  });

  // Dec 24 2026: several calls; the status names the caller's live one first, else its newest.
  it('GET /voice/status picks the caller\'s live call among several', async () => {
    const base = { owner: { isLocal: true, key: '' }, target: null };
    const calls = [
      { ...base, callId: 'c-1', startedAt: 1, paused: false, pausedAt: null, live: true },
      { ...base, callId: 'c-2', startedAt: 2, paused: true, pausedAt: 3, live: false },
    ];
    const { a } = app({ calls: () => calls });
    expect((await request(a).get('/api/voice/status')).body.data.call).toEqual({ callId: 'c-1', startedAt: 1, mine: false, paused: false });
    const paused = app({ calls: () => calls.map((c) => ({ ...c, paused: true, live: false })) });
    expect((await request(paused.a).get('/api/voice/status')).body.data.call).toMatchObject({ callId: 'c-2', paused: true });
  });

  describe('POST /voice/call/:id/pause (Dec 24 2026)', () => {
    it('pauses and resumes a call its caller may control', async () => {
      const setPaused = vi.fn(async (_id: string, _c: unknown, paused: boolean) => ({ paused, active: true }));
      const { a } = app({ setPaused });
      const res = await request(a).post('/api/voice/call/call-1/pause').send({ paused: true });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { callId: 'call-1', paused: true } });
      expect(setPaused).toHaveBeenCalledWith('call-1', { isLocal: true, key: '' }, true);
      expect((await request(a).post('/api/voice/call/call-1/pause').send({ paused: false })).body.data.paused).toBe(false);
    });

    it('is 404 for an unknown or another device\'s call', async () => {
      const { a } = app({ setPaused: vi.fn(async () => null) }, false);
      const res = await request(a).post('/api/voice/call/call-1/pause').send({ paused: true });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('not_found');
    });

    it('refuses a body that is not exactly { paused: boolean }', async () => {
      const setPaused = vi.fn();
      const { a } = app({ setPaused });
      for (const body of [{}, { paused: 'yes' }, { paused: true, extra: 1 }]) {
        expect((await request(a).post('/api/voice/call/call-1/pause').send(body)).status).toBe(400);
      }
      expect(setPaused).not.toHaveBeenCalled();
    });

    it('says 504 timeout when a switch never finished', async () => {
      const { a } = app({ setPaused: vi.fn(async () => { throw new SwitchTimeoutError(); }) });
      const res = await request(a).post('/api/voice/call/call-1/pause').send({ paused: false });
      expect(res.status).toBe(504);
      expect(res.body.code).toBe('timeout');
    });

    it('says when a resume could not reopen the line and the call ended', async () => {
      const { a } = app({ setPaused: vi.fn(async () => ({ paused: false, active: false })) });
      const res = await request(a).post('/api/voice/call/call-1/pause').send({ paused: false });
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('resume_failed');
    });
  });

  describe('GET /voice/active-calls (Dec 24 2026)', () => {
    it('lists the caller\'s own calls', async () => {
      const listCalls = vi.fn(() => [{ callId: 'c-1', startedAt: 1, target: null, centralId: 'c1', paused: false, pausedAt: null, pausedForMs: null, live: true, waiting: null }]);
      const { a } = app({ listCalls }, false);
      const res = await request(a).get('/api/voice/active-calls');
      expect(res.body).toEqual({ success: true, data: { calls: listCalls.mock.results[0].value } });
      expect(listCalls).toHaveBeenCalledWith({ isLocal: false, key: 'lineage-phone' });
    });

    it('is 404 on a server without it', async () => {
      const { a } = app();
      expect((await request(a).get('/api/voice/active-calls')).status).toBe(404);
    });
  });

  it('answers 409 busy while another call is being set up', async () => {
    const { a } = app({ startCall: vi.fn(async () => { throw new CallBusyError(); }) });
    const res = await request(a).post('/api/voice/call').send({ audio: 'pcm16' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('busy');
  });

  it(`allows ${CALL_STARTS_PER_MINUTE} call starts a minute, then 429`, async () => {
    let clock = 0;
    const { a, deps } = app({ now: () => clock });
    for (let i = 0; i < CALL_STARTS_PER_MINUTE; i += 1) {
      expect((await request(a).post('/api/voice/call').send({ audio: 'pcm16' })).status).toBe(201);
    }
    const over = await request(a).post('/api/voice/call').send({ audio: 'pcm16' });
    expect(over.status).toBe(429);
    expect(over.body.code).toBe('rate_limited');
    expect(deps.startCall).toHaveBeenCalledTimes(CALL_STARTS_PER_MINUTE);
    clock = 60_000;
    expect((await request(a).post('/api/voice/call').send({ audio: 'pcm16' })).status).toBe(201);
  });

  it('settings are this Mac only', async () => {
    const { a } = app({}, false);
    expect((await request(a).get('/api/voice/settings')).status).toBe(404);
    expect((await request(a).put('/api/voice/settings').send({ voice: 'Puck' })).status).toBe(404);
  });

  it('PUT /voice/settings takes the language and the typed-words switch, and refuses another language (Dec 8 2026)', async () => {
    const { a, deps: d } = app();
    expect((await request(a).put('/api/voice/settings').send({ language: 'zh', vocabularyFromPrompts: false })).status).toBe(200);
    expect(d.saveSettings).toHaveBeenCalledWith({ language: 'zh', vocabularyFromPrompts: false });
    expect((await request(a).put('/api/voice/settings').send({ language: 'fr' })).status).toBe(400);
  });

  it('GET /voice/settings never returns the key', async () => {
    const { a } = app();
    const res = await request(a).get('/api/voice/settings');
    expect(res.body.data).toMatchObject({ configured: true, keyHint: '…4567', dictationConfigured: true, dictationKeyHint: '…0123', voice: 'Kore', brainCentralId: null });
    expect(JSON.stringify(res.body)).not.toContain(GKEY.slice(0, 20));
  });

  it('PUT /voice/settings saves a valid patch and refuses a bad one', async () => {
    const { a, deps } = app();
    const ok = await request(a).put('/api/voice/settings').send({ geminiApiKey: null, voice: 'Puck' });
    expect(ok.status).toBe(200);
    expect(deps.saveSettings).toHaveBeenCalledWith({ geminiApiKey: null, voice: 'Puck' });
    expect(ok.body.data.configured).toBe(false);
    expect((await request(a).put('/api/voice/settings').send({ geminiApiKey: GKEY })).status).toBe(200);
    // GPT-Live's lowercase voice names are not Gemini voices.
    expect((await request(a).put('/api/voice/settings').send({ voice: 'marin' })).status).toBe(400);
    expect((await request(a).put('/api/voice/settings').send({ apiKey: 'short' })).status).toBe(400);
    expect((await request(a).put('/api/voice/settings').send({ voice: 'Bad Voice!' })).status).toBe(400);
    expect((await request(a).put('/api/voice/settings').send({ extra: 1 })).status).toBe(400);
  });
});
