// callControl.test.ts — the desktop's pause/resume and live-call list requests (Dec 24 2026, several calls).
import { describe, expect, it, vi } from 'vitest';
import { parseActiveCalls, requestActiveCalls, requestPause } from './callControl';
import type { HttpRequest } from '../../../mobile/shell/src/http';

const line = { origin: 'http://localhost:3333', token: '' };

function http(answer: (req: HttpRequest) => { status: number; data: unknown } | Promise<never>) {
  const sent: HttpRequest[] = [];
  return { sent, http: { request: vi.fn(async (req: HttpRequest) => { sent.push(req); return answer(req); }) } };
}

const summary = {
  callId: 'c1', startedAt: 10, target: { sessionId: 's1', title: 'KTS' }, paused: false, pausedAt: null,
  pausedForMs: null, live: true, waiting: null,
};

describe('requestPause', () => {
  it('POSTs {paused} to the call and reads 200 as done', async () => {
    const { http: h, sent } = http(() => ({ status: 200, data: { success: true, data: { callId: 'c1', paused: true } } }));
    expect(await requestPause(h, line, 'c 1', true)).toEqual({ ok: true });
    expect(sent[0]).toMatchObject({ method: 'POST', url: 'http://localhost:3333/api/voice/call/c%201/pause', body: { paused: true } });
  });

  it('tells an ended call (404, resume_failed) from a passing failure', async () => {
    expect(await requestPause(http(() => ({ status: 404, data: { code: 'not_found' } })).http, line, 'c1', false)).toEqual({ ok: false, ended: true, unsure: false });
    expect(await requestPause(http(() => ({ status: 502, data: { code: 'resume_failed' } })).http, line, 'c1', false)).toEqual({ ok: false, ended: true, unsure: false });
    expect(await requestPause(http(() => ({ status: 500, data: { code: 'failed' } })).http, line, 'c1', false)).toEqual({ ok: false, ended: false, unsure: false });
  });

  it('a 504 timeout or no answer is unsure: the live-call list settles it', async () => {
    expect(await requestPause(http(() => ({ status: 504, data: { code: 'timeout' } })).http, line, 'c1', false)).toEqual({ ok: false, ended: false, unsure: true });
    expect(await requestPause(http(() => Promise.reject(new Error('offline'))).http, line, 'c1', false)).toEqual({ ok: false, ended: false, unsure: true });
  });
});

describe('active calls', () => {
  it('parses the server list and keeps only well-formed calls', () => {
    const parsed = parseActiveCalls({ calls: [summary, { callId: 3 }, { ...summary, callId: 'c2', target: null, centralId: 'g1', paused: true, pausedAt: 5, pausedForMs: 60_000, live: false, waiting: 'approval' }] });
    expect(parsed?.map((c) => [c.callId, c.paused, c.waiting, c.centralId ?? null])).toEqual([
      ['c1', false, null, null],
      ['c2', true, 'approval', 'g1'],
    ]);
    expect(parseActiveCalls({ nope: 1 })).toBeNull();
  });

  it('reads GET /api/voice/active-calls; null on a refusal or an older server', async () => {
    const { http: h, sent } = http(() => ({ status: 200, data: { success: true, data: { calls: [summary] } } }));
    expect(await requestActiveCalls(h, line)).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'GET', url: 'http://localhost:3333/api/voice/active-calls' });
    expect(await requestActiveCalls(http(() => ({ status: 404, data: null })).http, line)).toBeNull();
    expect(await requestActiveCalls(http(() => ({ status: 200, data: { success: true } })).http, line)).toBeNull();
  });
});
