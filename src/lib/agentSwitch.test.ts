// agentSwitch.test.ts — the client half of Switch agent (Dec 11 2026): which choices are blocked, and that a
// switch posts the route, then sends the handoff prompt it got back.
import { describe, it, expect, vi, afterEach } from 'vitest';

const sendPrompt = vi.fn();
vi.mock('@/lib/chat/promptApi', () => ({ sendPrompt: (...a: unknown[]) => sendPrompt(...a) }));
import { currentAgent, requestAgentSwitch, switchBlockedReason } from './agentSwitch';

afterEach(() => { vi.unstubAllGlobals(); sendPrompt.mockReset(); });

describe('switchBlockedReason', () => {
  it('blocks a busy card and an agent turned off, but never Codex for being off', () => {
    expect(switchBlockedReason('working', 'codex', ['claude'])).toMatch(/Busy/);
    expect(switchBlockedReason('waiting', 'opencode', ['claude'])).toMatch(/Turned off/);
    expect(switchBlockedReason('waiting', 'codex', ['claude'])).toBeNull();
    expect(switchBlockedReason('idle', 'opencode', null)).toBeNull();
  });
  it('reads the current agent like the server', () => {
    expect(currentAgent({ startupCommand: 'agy', cliSource: 'claude' })).toBe('antigravity');
    expect(currentAgent({ cliSource: 'codex' })).toBe('codex');
  });
});

describe('requestAgentSwitch', () => {
  it('posts the switch, then sends the handoff prompt', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, prompt: 'Read /h.md', resumed: true }) }));
    vi.stubGlobal('fetch', fetchMock);
    sendPrompt.mockResolvedValue({ ok: true, key: 'k' });
    await expect(requestAgentSwitch('s 1', 'codex')).resolves.toEqual({ ok: true, resumed: true, promptSent: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s%201/switch-agent', expect.objectContaining({ method: 'POST', body: JSON.stringify({ to: 'codex' }) }));
    expect(sendPrompt).toHaveBeenCalledWith('s 1', { text: 'Read /h.md', mode: 'now' });
  });
  it('answers the server’s refusal and sends nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ ok: false, error: 'This session is busy' }) })));
    await expect(requestAgentSwitch('s1', 'codex')).resolves.toEqual({ ok: false, error: 'This session is busy' });
    expect(sendPrompt).not.toHaveBeenCalled();
  });
  it('never throws when the Mac can’t be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await expect(requestAgentSwitch('s1', 'codex')).resolves.toMatchObject({ ok: false });
  });
});
