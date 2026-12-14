// The + NEW menu's agents (Dec 8 2026): enabled ones, plus installed ones still off (to be turned on first), and
// turning one on keeps every agent already on and the hook density.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAgentCli, offeredLaunchers } from './installedAgentsStore';
import { useEnabledAgentsStore } from './enabledAgentsStore';

const kinds = (list: ReturnType<typeof offeredLaunchers>) => list.map((o) => [o.launcher.kind, o.needsEnable]);

describe('offeredLaunchers', () => {
  it('Claude and Codex always; an extra agent when it is on, or installed (then marked to turn on)', () => {
    expect(kinds(offeredLaunchers(['claude'], null))).toEqual([['claude', false], ['codex', false]]);
    expect(kinds(offeredLaunchers(['claude', 'opencode'], ['claude', 'antigravity']))).toEqual([
      ['claude', false], ['codex', false], ['opencode', false], ['antigravity', true],
    ]);
  });

  it('an extra agent neither on nor installed is not offered', () => {
    expect(kinds(offeredLaunchers(['claude'], ['claude', 'codex']))).toEqual([['claude', false], ['codex', false]]);
  });
});

describe('enableAgentCli', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('installs hooks for the agents already on plus this one, at the current density, then refreshes the menus', async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/hooks/status') return new Response(JSON.stringify({ density: 'low', enabledClis: ['claude', 'codex'] }));
      if (url === '/api/hooks/install') return new Response(JSON.stringify({ ok: true }));
      return new Response(JSON.stringify({ enabledClis: ['claude', 'codex', 'opencode'] }));
    }));
    expect(await enableAgentCli('opencode')).toBeNull();
    expect(calls[1]).toEqual({ url: '/api/hooks/install', body: { density: 'low', enabledClis: ['claude', 'codex', 'opencode'] } });
    expect(useEnabledAgentsStore.getState().enabledClis).toEqual(['claude', 'codex', 'opencode']);
  });

  it('says why when the install is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url === '/api/hooks/status' ? new Response(JSON.stringify({ density: 'medium', enabledClis: ['claude'] })) : new Response('{}', { status: 500 })));
    expect(await enableAgentCli('antigravity')).toMatch(/Could not install its hooks/);
  });
});
