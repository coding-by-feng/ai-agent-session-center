import { describe, it, expect, vi } from 'vitest';
import {
  addCentralReplies, addTranscript, centralOnScreen, callEventEffect, formatDuration, parseCallRequest, parseProgress, requestCall, requestEnd,
  requestPause, requestProgress, CALL_MESSAGES,
} from './voiceCall.js';
import type { HttpRequest, HttpRequester } from './http.js';

const line = { origin: 'http://100.64.0.2:3334', token: 'tok' };

function requester(status: number, data: unknown): HttpRequester & { last: () => HttpRequest } {
  const calls: HttpRequest[] = [];
  return {
    request: vi.fn(async (req: HttpRequest) => { calls.push(req); return { status, data }; }),
    last: () => calls[calls.length - 1],
  };
}

describe('parseCallRequest', () => {
  it('reads ?call=1 and a safe back path', () => {
    expect(parseCallRequest('?call=1&back=%2F%3Fsession%3Dabc')).toEqual({ back: '/?session=abc' });
    expect(parseCallRequest('?call=1')).toEqual({ back: '/' });
  });

  it('refuses a back that leaves the Mac', () => {
    expect(parseCallRequest('?call=1&back=https%3A%2F%2Fevil.example')).toEqual({ back: '/' });
    expect(parseCallRequest('?call=1&back=%2F%2Fevil.example')).toEqual({ back: '/' });
  });

  it('is null without call=1', () => {
    expect(parseCallRequest('?reauth=1')).toBeNull();
  });
});

describe('parseCallRequest: a call to one session (Dec 2 2026)', () => {
  it('reads the session id and title', () => {
    expect(parseCallRequest('?call=1&back=%2Fsessions&session=term-1&title=KTS%20review'))
      .toEqual({ back: '/sessions', session: { id: 'term-1', title: 'KTS review' } });
  });

  it('ignores an id with control characters, and names an untitled session', () => {
    expect(parseCallRequest('?call=1&session=a%0Ab')).toEqual({ back: '/' });
    expect(parseCallRequest('?call=1&session=s1')).toEqual({ back: '/', session: { id: 's1', title: 'this session' } });
  });
});

describe('requestCall', () => {
  // Dec 20 2026: Gemini through the Mac: the answer is the call's audio socket, with its one-time ticket.
  const STARTED = { success: true, data: { callId: 'call_1', ticket: 't/k+1', audioPath: '/api/voice/call/call_1/audio' } };

  it('asks for a PCM call with the session token and answers the call id and its audio socket URL', async () => {
    const http = requester(201, STARTED);
    await expect(requestCall(http, line)).resolves.toEqual({
      ok: true, callId: 'call_1', audioUrl: 'ws://100.64.0.2:3334/api/voice/call/call_1/audio?ticket=t%2Fk%2B1',
    });
    expect(http.last()).toMatchObject({
      method: 'POST',
      url: 'http://100.64.0.2:3334/api/voice/call',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: { audio: 'pcm16' },
    });
  });

  it('uses wss for an https Mac', async () => {
    const http = requester(201, STARTED);
    const res = await requestCall(http, { origin: 'https://192.168.1.5:3443', token: 'tok' });
    expect(res).toMatchObject({ ok: true, audioUrl: 'wss://192.168.1.5:3443/api/voice/call/call_1/audio?ticket=t%2Fk%2B1' });
  });

  it('sends the session id for a call to one session (Dec 2 2026)', async () => {
    const http = requester(201, STARTED);
    await requestCall(http, line, 'term-1');
    expect(http.last()).toMatchObject({ body: { audio: 'pcm16', sessionId: 'term-1' } });
  });

  it('says the Mac needs an update when it answers with a WebRTC SDP (a Mac from before Gemini)', async () => {
    const http = requester(201, { success: true, data: { callId: 'c', sdp: 'v=0 answer' } });
    await expect(requestCall(http, line)).resolves.toEqual({ ok: false, message: CALL_MESSAGES.oldMac });
  });

  it('refuses an audio path that is not a call audio path', async () => {
    const http = requester(201, { success: true, data: { callId: 'c', ticket: 't', audioPath: '//evil.example/x' } });
    await expect(requestCall(http, line)).resolves.toEqual({ ok: false, message: CALL_MESSAGES.failed });
  });

  it("passes on the Mac's own reason for a refusal", async () => {
    const http = requester(409, { success: false, code: 'no_key', error: 'Add a Gemini API key in Settings → Voice on this Mac.' });
    await expect(requestCall(http, line)).resolves.toEqual({ ok: false, message: 'Add a Gemini API key in Settings → Voice on this Mac.' });
  });

  it('says the Mac needs an update when it has no voice route', async () => {
    const http = requester(404, null);
    await expect(requestCall(http, line)).resolves.toEqual({ ok: false, message: CALL_MESSAGES.oldMac });
  });

  it('says offline when the request fails', async () => {
    const http: HttpRequester = { request: vi.fn(async () => { throw new Error('down'); }) };
    await expect(requestCall(http, line)).resolves.toEqual({ ok: false, message: CALL_MESSAGES.offline });
  });

  it('refuses an answer without a call id or ticket', async () => {
    const http = requester(201, { success: true, data: { callId: 'c' } });
    await expect(requestCall(http, line)).resolves.toEqual({ ok: false, message: CALL_MESSAGES.failed });
  });
});

describe('requestEnd', () => {
  it('posts to the call end route, never throwing', async () => {
    const http = requester(200, {});
    await requestEnd(http, line, 'call_1');
    expect(http.last()).toMatchObject({ method: 'POST', url: 'http://100.64.0.2:3334/api/voice/call/call_1/end' });
    const broken: HttpRequester = { request: vi.fn(async () => { throw new Error('x'); }) };
    await expect(requestEnd(broken, line, 'call_1')).resolves.toBeUndefined();
  });
});

describe('requestPause (Dec 24 2026)', () => {
  it('tells the Mac the call is paused or resumed, never throwing', async () => {
    const http = requester(200, { success: true, data: { callId: 'call_1', paused: true } });
    await expect(requestPause(http, line, 'call_1', true)).resolves.toBe(true);
    expect(http.last()).toMatchObject({ method: 'POST', url: 'http://100.64.0.2:3334/api/voice/call/call_1/pause', body: { paused: true } });
    await requestPause(http, line, 'call_1', false);
    expect(http.last()).toMatchObject({ body: { paused: false } });
  });

  it('answers false for an older Mac without the route or a failed request', async () => {
    await expect(requestPause(requester(404, {}), line, 'call_1', true)).resolves.toBe(false);
    const broken: HttpRequester = { request: vi.fn(async () => { throw new Error('x'); }) };
    await expect(requestPause(broken, line, 'call_1', true)).resolves.toBe(false);
  });
});

describe('callEventEffect', () => {
  it('reads transcript and close frames from the Mac\'s call socket', () => {
    expect(callEventEffect({ t: 'tr', role: 'you', delta: 'hi' })).toEqual({ kind: 'transcript', role: 'you', delta: 'hi' });
    expect(callEventEffect({ t: 'tr', role: 'aasc', delta: 'yo' })).toEqual({ kind: 'transcript', role: 'aasc', delta: 'yo' });
    expect(callEventEffect({ t: 'tr', role: 'central', delta: 'x' })).toBeNull();
    expect(callEventEffect({ t: 'closed', reason: 'expired' })).toEqual({ kind: 'closed', reason: 'expired' });
    expect(callEventEffect({ t: 'a', d: 'AAAA' })).toBeNull();
    expect(callEventEffect({ type: 'session.input_transcript.delta', delta: 'old' })).toBeNull();
    expect(callEventEffect(null)).toBeNull();
  });
});

describe('addTranscript', () => {
  it("joins one speaker's deltas and keeps the newest lines", () => {
    let lines = addTranscript([], 'you', 'What ');
    lines = addTranscript(lines, 'you', 'is up?');
    lines = addTranscript(lines, 'aasc', 'All good.');
    expect(lines).toEqual([{ role: 'you', text: 'What is up?' }, { role: 'aasc', text: 'All good.' }]);
    let many = lines;
    for (let i = 0; i < 50; i += 1) many = addTranscript(many, i % 2 ? 'you' : 'aasc', `t${i}`);
    expect(many.length).toBe(40);
  });
});

describe('formatDuration', () => {
  it('formats minutes and seconds', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(252_000)).toBe('4:12');
    expect(formatDuration(3_725_000)).toBe('62:05');
  });
});

describe('requestProgress (Nov 22 2026)', () => {
  const view = {
    central: { title: 'Voice', state: 'working', step: 'Checking your sessions', elapsedMs: 5, cli: 'codex' },
    tasks: [{ title: 'AASC docs', state: 'working' }],
    replies: [{ at: 9, text: 'Done.' }],
    pending: [{ id: 'att1', kind: 'photo', name: 'receipt.jpg' }],
  };

  it('reads the call’s progress with the session token', async () => {
    const http = requester(200, { success: true, data: view });
    await expect(requestProgress(http, line, 'call_1')).resolves.toEqual(view);
    expect(http.last()).toMatchObject({ method: 'GET', url: 'http://100.64.0.2:3334/api/voice/call/call_1/progress' });
    expect(http.last().headers).toMatchObject({ Authorization: 'Bearer tok' });
  });

  it('is null for a refusal, an old Mac, or a failed request', async () => {
    await expect(requestProgress(requester(404, {}), line, 'call_1')).resolves.toBeNull();
    const broken: HttpRequester = { request: vi.fn(async () => { throw new Error('x'); }) };
    await expect(requestProgress(broken, line, 'call_1')).resolves.toBeNull();
  });
});

describe('parseProgress', () => {
  it('keeps only well-formed parts', () => {
    expect(parseProgress({
      central: { title: 'Voice', state: 'sleeping', step: 3, elapsedMs: -4 },
      tasks: [{ title: 'ok', state: 'finished' }, { title: 5, state: 'working' }, { title: 'bad', state: 'nope' }],
      replies: [{ at: 1, text: 'hi' }, { at: 'x', text: 'no' }],
      pending: [{ id: 'a', kind: 'photo', name: 'x.jpg' }, { id: 'b', kind: 'other', name: 'y' }],
    })).toEqual({
      central: { title: 'Voice', state: 'working', step: null, elapsedMs: null },
      tasks: [{ title: 'ok', state: 'finished' }],
      replies: [{ at: 1, text: 'hi' }],
      pending: [{ id: 'a', kind: 'photo', name: 'x.jpg' }],
    });
    expect(parseProgress(null)).toBeNull();
    // An older Mac sends no `pending`: nothing waits.
    expect(parseProgress({ central: null, tasks: [], replies: [] })).toEqual({ central: null, tasks: [], replies: [], pending: [] });
  });
});

describe('a reply\'s on-screen part (Nov 23 2026)', () => {
  it('parseProgress keeps a string screen part and drops anything else', () => {
    expect(parseProgress({ central: null, tasks: [], replies: [{ at: 1, text: 'hi', screen: '| a |\n| - |' }, { at: 2, text: 'x', screen: 7 }] })?.replies)
      .toEqual([{ at: 1, text: 'hi', screen: '| a |\n| - |' }, { at: 2, text: 'x' }]);
  });

  it('addCentralReplies carries it onto the Central line', () => {
    const { lines } = addCentralReplies([], [], [{ at: 9, text: 'Two changes.', screen: '- one\n- two' }]);
    expect(lines).toEqual([{ role: 'central', text: 'Two changes.', screen: '- one\n- two' }]);
  });
});

describe('centralOnScreen', () => {
  it('puts the elapsed time on this phone’s clock', () => {
    expect(centralOnScreen({ title: 'Voice', state: 'working', step: 'Thinking', elapsedMs: 3_000 }, 10_000))
      .toEqual({ title: 'Voice', state: 'working', step: 'Thinking', since: 7_000 });
    expect(centralOnScreen({ title: 'Voice', state: 'idle', step: null, elapsedMs: null }, 10_000)?.since).toBeNull();
    expect(centralOnScreen(null, 10_000)).toBeNull();
  });
});

describe('addCentralReplies', () => {
  it('adds each reply once, as a Central line, after what was said', () => {
    const said = addTranscript([], 'aasc', 'Let me check.');
    const first = addCentralReplies(said, [], [{ at: 9, text: 'v2.10.80 adds dictation.' }]);
    expect(first.lines).toEqual([{ role: 'aasc', text: 'Let me check.' }, { role: 'central', text: 'v2.10.80 adds dictation.' }]);
    expect(first.seen).toEqual([9]);
    const again = addCentralReplies(first.lines, first.seen, [{ at: 9, text: 'v2.10.80 adds dictation.' }]);
    expect(again.lines).toBe(first.lines);
  });

  it('starts a new voice line after a Central line, never joining across it', () => {
    const { lines } = addCentralReplies(addTranscript([], 'aasc', 'One.'), [], [{ at: 1, text: 'Reply.' }]);
    expect(addTranscript(lines, 'aasc', 'Two.').map((l) => l.role)).toEqual(['aasc', 'central', 'aasc']);
  });
});
