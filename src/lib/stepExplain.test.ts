// lib/stepExplain (Dec 3 2026): keys, the POST body, the saved source text and the request's errors as words.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { explainBody, explainKey, explainSelection, fetchExplanation, type ExplainTarget } from './stepExplain';

const STEP: ExplainTarget = { kind: 'step', at: 7, tool: 'mcp__x__y', nth: 2 };
const RUN: ExplainTarget = { kind: 'subagent', agentId: 'a1', version: 'working:3' };

afterEach(() => vi.unstubAllGlobals());

describe('explainKey / explainBody', () => {
  it('a key per session, target and depth; a subagent’s includes its version', () => {
    expect(explainKey('s', STEP, 'simple')).toBe('explain-step|s|step|7|mcp__x__y|2|simple');
    expect(explainKey('s', RUN, 'detailed')).toBe('explain-step|s|subagent|a1|working:3|detailed');
    expect(explainKey('s', { ...RUN, version: 'done:9' }, 'detailed')).not.toBe(explainKey('s', RUN, 'detailed'));
  });
  it('the body never sends the client-only version', () => {
    expect(explainBody(STEP, 'simple')).toEqual({ kind: 'step', at: 7, tool: 'mcp__x__y', nth: 2, depth: 'simple' });
    expect(explainBody(RUN, 'detailed')).toEqual({ kind: 'subagent', agentId: 'a1', depth: 'detailed' });
  });
});

describe('explainSelection', () => {
  it('heads what was explained with its label and depth', () => {
    expect(explainSelection({ title: 'Bash · leader · 10:00:00', text: 'ls' }, 'detailed')).toBe('Bash · leader · 10:00:00 · Detailed\nls');
    expect(explainSelection({ title: 'Explore subagent', text: '  ' }, 'simple')).toBe('Explore subagent · Simple');
  });
});

describe('fetchExplanation', () => {
  const answer = (status: number, body: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));

  it('returns the text', async () => {
    answer(200, JSON.stringify({ success: true, data: { text: 'ok' } }));
    await expect(fetchExplanation('s 1', STEP, 'simple')).resolves.toBe('ok');
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/sessions/s%201/explain');
  });
  it('a refusal throws the server’s words', async () => {
    answer(404, JSON.stringify({ success: false, error: 'Session not found' }));
    await expect(fetchExplanation('s', STEP, 'simple')).rejects.toThrow('Session not found');
  });
  it('an older server without the route says to update it', async () => {
    answer(404, '<!DOCTYPE html><pre>Cannot POST /api/sessions/s/explain</pre>');
    await expect(fetchExplanation('s', STEP, 'simple')).rejects.toThrow('update it to the latest version');
  });
  it('no server says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(fetchExplanation('s', STEP, 'simple')).rejects.toThrow('Couldn’t reach the server. Try again.');
  });
});
