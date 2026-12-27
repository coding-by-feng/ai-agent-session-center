import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import {
  openGeminiCall, setupMessage, setupFailure, GEMINI_LIVE_MODEL, GEMINI_LIVE_URL, ASK_TOOL, STATUS_TOOL, INPUT_AUDIO_MIME,
  type LiveSocketLike, LINE_BUFFER_MAX } from '../../server/voice/geminiLive.js';
import { LiveApiError, type LiveEvent } from '../../server/voice/liveApi.js';

const KEY = 'AIzaSy-secret-gemini-key-1234567890';

class FakeSocket extends EventEmitter implements LiveSocketLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  closedWith: number | null = null;
  constructor(readonly url: string) { super(); }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(code = 1000): void { this.closedWith = code; }
  open(): void { this.readyState = 1; this.emit('open'); }
  server(msg: unknown): void { this.emit('message', Buffer.from(JSON.stringify(msg))); }
  drop(code: number, reason = ''): void { this.readyState = 3; this.emit('close', code, Buffer.from(reason)); }
  of(key: string): Array<Record<string, unknown>> { return this.sent.filter((m) => key in m); }
}

function harness(extra: Partial<Parameters<typeof openGeminiCall>[0]> = {}) {
  const sockets: FakeSocket[] = [];
  const call = openGeminiCall({
    apiKey: KEY, instructions: 'Be brief.', voice: 'Kore',
    connect: (url) => { const s = new FakeSocket(url); sockets.push(s); return s; },
    reconnectDelaysMs: [10, 10],
    ...extra,
  });
  const events: LiveEvent[] = [];
  call.onEvent((e) => events.push(e));
  const live = (s = sockets[sockets.length - 1]) => { s.open(); s.server({ setupComplete: {} }); return s; };
  return { call, sockets, events, live };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('setupMessage', () => {
  it('asks for audio in the chosen voice, both transcripts, the two tools and resumption', () => {
    const m = setupMessage({ instructions: 'Be brief.', voice: 'Kore', handle: null }).setup as Record<string, any>;
    expect(m.model).toBe(`models/${GEMINI_LIVE_MODEL}`);
    expect(m.generationConfig).toEqual({ responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } });
    expect(m.systemInstruction).toEqual({ parts: [{ text: 'Be brief.' }] });
    expect(m.inputAudioTranscription).toEqual({});
    expect(m.outputAudioTranscription).toEqual({});
    expect(m.sessionResumption).toEqual({});
    const fns = m.tools[0].functionDeclarations;
    expect(fns.map((f: { name: string }) => f.name)).toEqual([ASK_TOOL, STATUS_TOOL]);
    expect(fns[0].behavior).toBe('NON_BLOCKING');
  });

  it('resumes with a handle', () => {
    expect((setupMessage({ instructions: '', voice: 'Kore', handle: 'h1' }).setup as Record<string, unknown>).sessionResumption).toEqual({ handle: 'h1' });
  });
});

describe('openGeminiCall', () => {
  it('connects with the key in the URL, sends setup on open, and is ready on setupComplete', async () => {
    const { call, sockets, live } = harness();
    expect(sockets[0].url).toBe(`${GEMINI_LIVE_URL}?key=${encodeURIComponent(KEY)}`);
    live();
    expect(sockets[0].of('setup')).toHaveLength(1);
    await expect(call.ready).resolves.toBeUndefined();
  });

  it('rejects with a key failure when Google refuses the key, and never shows the key', async () => {
    const { call, sockets } = harness();
    sockets[0].open();
    sockets[0].drop(1008, `API key not valid. key=${KEY}`);
    const err = await call.ready.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LiveApiError);
    expect((err as LiveApiError).reason).toBe('key');
    expect((err as LiveApiError).message).not.toContain(KEY);
  });

  it('gives up the setup after its timeout', async () => {
    const { call, sockets } = harness({ setupTimeoutMs: 100 });
    sockets[0].open();
    vi.advanceTimersByTime(101);
    await expect(call.ready).rejects.toBeInstanceOf(LiveApiError);
  });

  it('turns transcripts into the call\'s transcript deltas', () => {
    const { sockets, events, live } = harness();
    live();
    sockets[0].server({ serverContent: { inputTranscription: { text: 'what is running' } } });
    sockets[0].server({ serverContent: { outputTranscription: { text: 'Two sessions.' } } });
    expect(events.map((e) => [e.type, e.delta])).toEqual([
      ['session.input_transcript.delta', 'what is running'],
      ['session.output_transcript.delta', 'Two sessions.'],
    ]);
  });

  it('hands ask_aasc to the call as a delegation and answers it with a WHEN_IDLE tool response', () => {
    const { call, sockets, events, live } = harness();
    const s = live();
    s.server({ toolCall: { functionCalls: [{ id: 'fc1', name: ASK_TOOL, args: { request: 'start a session' } }] } });
    const d = events.find((e) => e.type === 'session.delegation.created');
    expect(d?.delegation).toEqual({ id: 'fc1', target: 'client' });
    call.send({ type: 'session.commentary.append', delegation_id: 'fc1', content: 'Started it.' });
    expect(s.of('toolResponse')).toEqual([{ toolResponse: { functionResponses: [{ id: 'fc1', name: ASK_TOOL, response: { result: 'Started it.' }, scheduling: 'WHEN_IDLE' }] } }]);
  });

  it('answers aasc_status itself with the latest digest', () => {
    const { call, sockets, live } = harness();
    const s = live();
    call.send({ type: 'session.thinking.append', delegation_id: null, content: '2 working, 1 needs you' });
    s.server({ toolCall: { functionCalls: [{ id: 'st', name: STATUS_TOOL, args: {} }] } });
    expect(s.of('toolResponse')[0]).toEqual({ toolResponse: { functionResponses: [{ id: 'st', name: STATUS_TOOL, response: { result: '2 working, 1 needs you' } }] } });
  });

  it('says a note as a user turn, held until the voice finishes speaking', () => {
    const { call, sockets, live } = harness();
    const s = live();
    s.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm', data: 'AAAA' } }] } } });
    call.send({ type: 'session.commentary.append', delegation_id: null, content: 'Build finished.' });
    expect(s.of('clientContent')).toHaveLength(0);
    s.server({ serverContent: { turnComplete: true } });
    const cc = s.of('clientContent')[0].clientContent as { turns: Array<{ parts: Array<{ text: string }> }>; turnComplete: boolean };
    expect(cc.turnComplete).toBe(true);
    expect(cc.turns[0].parts[0].text).toContain('Build finished.');
  });

  it('says the answer to a cancelled call as a note instead', () => {
    const { call, sockets, live } = harness();
    const s = live();
    s.server({ toolCall: { functionCalls: [{ id: 'fc1', name: ASK_TOOL, args: {} }] } });
    s.server({ toolCallCancellation: { ids: ['fc1'] } });
    call.send({ type: 'session.commentary.append', delegation_id: 'fc1', content: 'Done.' });
    expect(s.of('toolResponse')).toHaveLength(0);
    expect(s.of('clientContent')).toHaveLength(1);
  });

  it('sends a notice as silent context (no turn)', () => {
    const { call, sockets, live } = harness();
    const s = live();
    call.send({ type: 'session.thinking.append', delegation_id: null, notice: true, content: 'The user added a photo.' });
    expect((s.of('clientContent')[0].clientContent as { turnComplete: boolean }).turnComplete).toBe(false);
  });

  it('passes audio both ways and tells the device when it was interrupted', () => {
    const { call, sockets, live } = harness();
    const heard: string[] = [];
    let interrupted = 0;
    call.onAudio((b) => heard.push(b));
    call.onInterrupted(() => { interrupted += 1; });
    call.sendAudio('BBBB'); // before setup: dropped
    const s = live();
    call.sendAudio('CCCC');
    expect(s.of('realtimeInput')).toEqual([{ realtimeInput: { audio: { mimeType: INPUT_AUDIO_MIME, data: 'CCCC' } } }]);
    s.server({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'DDDD' } }] } } });
    s.server({ serverContent: { interrupted: true } });
    expect(heard).toEqual(['DDDD']);
    expect(interrupted).toBe(1);
  });

  // Dec 20 2026 (review): a device can send faster than Google takes it; the line's own buffer is capped.
  it('holds device audio back while the line to Google is backed up, and sends it in order once there is room', () => {
    const { call, live } = harness();
    const s = live() as FakeSocket & { bufferedAmount: number };
    s.bufferedAmount = LINE_BUFFER_MAX + 1;
    call.sendAudio('EEEE');
    expect(s.of('realtimeInput')).toEqual([]);
    s.bufferedAmount = 0;
    call.sendAudio('FFFF');
    expect(s.of('realtimeInput').map((m) => (m.realtimeInput as { audio: { data: string } }).audio.data)).toEqual(['EEEE', 'FFFF']);
  });

  it('keeps a quiet (muted) call alive with audioStreamEnd', () => {
    const { sockets, live } = harness({ keepaliveMs: 4_000 });
    const s = live();
    vi.advanceTimersByTime(4_100);
    expect(s.of('realtimeInput')).toEqual([{ realtimeInput: { audioStreamEnd: true } }]);
  });

  it('reconnects with the newest resumption handle after a drop, without ending the call', () => {
    const { sockets, live, call } = harness();
    const ended = vi.fn();
    call.onClose(ended);
    const s = live();
    s.server({ sessionResumptionUpdate: { newHandle: 'h2', resumable: true } });
    s.drop(1011, 'internal');
    vi.advanceTimersByTime(10);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    expect((sockets[1].of('setup')[0].setup as Record<string, unknown>).sessionResumption).toEqual({ handle: 'h2' });
    expect(ended).not.toHaveBeenCalled();
  });

  it('reconnects on goAway', () => {
    const { sockets, live } = harness();
    const s = live();
    s.server({ sessionResumptionUpdate: { newHandle: 'h3', resumable: true } });
    s.server({ goAway: { timeLeft: '5s' } });
    vi.advanceTimersByTime(10);
    expect(sockets).toHaveLength(2);
  });

  // Dec 27 2026: a new line instead of ending the call.
  it('opens a new line when it drops before any handle came', () => {
    const { sockets, live, call } = harness();
    const ended = vi.fn();
    call.onClose(ended);
    live().drop(1011);
    vi.advanceTimersByTime(10);
    expect(sockets).toHaveLength(2);
    expect(ended).not.toHaveBeenCalled();
  });

  it('closes for good on session.close', () => {
    const { sockets, live, call } = harness();
    const ended = vi.fn();
    call.onClose(ended);
    const s = live();
    call.send({ type: 'session.close' });
    expect(s.closedWith).toBe(1000);
    expect(ended).toHaveBeenCalledTimes(1);
  });
});

describe('setupFailure', () => {
  it.each([
    [1008, 'API key not valid', 'key'],
    [1008, 'Permission denied', 'access'],
    [1008, 'Quota exceeded', 'rate'],
    [1007, 'Unsupported voice', 'bad_request'],
    [1011, 'RESOURCE_EXHAUSTED', 'rate'],
    [1011, 'internal', 'upstream'],
    [1006, '', 'network'],
  ])('%i %s → %s', (code, reason, want) => {
    expect(setupFailure(code, reason)).toBe(want);
  });
});
