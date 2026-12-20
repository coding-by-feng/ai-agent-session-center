import { describe, it, expect } from 'vitest';
import { failureOf, upstreamMessage, LiveApiError } from '../../server/voice/liveApi.js';

// Dec 20 2026: calls moved to Gemini (geminiLive.test.ts); what stays here is shared with OpenAI dictation.
describe('liveApi shared helpers', () => {
  it.each([
    [401, 'key'], [403, 'access'], [429, 'rate'], [400, 'bad_request'], [422, 'bad_request'], [500, 'upstream'], [503, 'upstream'],
  ])('failureOf(%i) is %s', (status, want) => {
    expect(failureOf(status)).toBe(want);
  });

  it('upstreamMessage gives OpenAI\'s message with the key taken out', async () => {
    const key = 'sk-proj-secret-key-value-1234567890';
    const res = new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${key}` } }), { status: 401 });
    expect(await upstreamMessage(res, key)).toBe('Incorrect API key provided: ***');
  });

  it('upstreamMessage falls back to the status for a body that is not JSON', async () => {
    expect(await upstreamMessage(new Response('<html>', { status: 502 }), 'k')).toBe('HTTP 502');
  });

  it('LiveApiError carries its reason and status', () => {
    const e = new LiveApiError('rate', 1011, 'slow down');
    expect([e.name, e.reason, e.status, e.message]).toEqual(['LiveApiError', 'rate', 1011, 'slow down']);
  });
});
