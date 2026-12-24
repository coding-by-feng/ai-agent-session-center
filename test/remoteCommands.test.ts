/**
 * The `/` list for another computer's session in this window's panel (Dec 14 2026): electron/remote/remoteCommands.ts.
 * Sign-in, fetch and the hub's folder lookup are fakes; nothing reaches a network or a process.
 */
import { describe, it, expect, vi } from 'vitest';
import { createRemoteCommands } from '../electron/remote/remoteCommands.js';

const ID = '11111111-2222-3333-4444-555555555555';
const catalogBody = {
  entries: [
    { name: 'punctuation', description: 'Punctuation drills', cli: 'claude', kind: 'skill', source: 'project', sourcePath: '/Users/kts/x/SKILL.md' },
    { name: 'other', description: '', cli: 'codex', kind: 'skill', source: 'global' },
  ],
  usage: { '/punctuation': 2 },
};

function setup(opts: { path?: string | null | undefined; status?: number; body?: string; signIn?: 'ok' | 'offline' } = {}) {
  const signIn = vi.fn(async () =>
    opts.signIn === 'offline'
      ? ({ ok: false, state: 'offline', message: 'MACMINI is offline' } as const)
      : ({ ok: true, origin: 'http://192.168.0.9:3333', token: 'tok-1' } as const));
  const fetch = vi.fn(async () => new Response(opts.body ?? JSON.stringify(catalogBody), { status: opts.status ?? 200 }));
  const projectPathOf = vi.fn(() => ('path' in opts ? opts.path : '/Users/kts/app'));
  const commandsFor = createRemoteCommands({ signIn, fetch, projectPathOf });
  return { signIn, fetch, projectPathOf, commandsFor };
}

describe('remote `/` list', () => {
  it("asks that computer for the session's own folder with the relay's held session", async () => {
    const { signIn, fetch, projectPathOf, commandsFor } = setup();
    const result = await commandsFor(ID, 'sess-1', 'claude');
    expect(projectPathOf).toHaveBeenCalledWith(ID, 'sess-1');
    expect(signIn).toHaveBeenCalledWith(ID, false);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.origin).toBe('http://192.168.0.9:3333');
    expect(u.pathname).toBe('/api/commands');
    expect(u.searchParams.get('cli')).toBe('claude');
    expect(u.searchParams.get('projectPath')).toBe('/Users/kts/app');
    expect((init.headers as Record<string, string>).Cookie).toBe('auth_token=tok-1');
    expect(result).toEqual({
      ok: true,
      catalog: {
        entries: [{ name: 'punctuation', description: 'Punctuation drills', cli: 'claude', kind: 'skill', source: 'project' }],
        usage: { '/punctuation': 2 },
      },
    });
  });

  it('hands the computer’s pin to the transport for a pinned https origin (Dec 24 2026)', async () => {
    const pin = 'ab'.repeat(32);
    const signIn = vi.fn(async () => ({ ok: true, origin: 'https://192.168.0.9:3333', token: 'tok-1', pin } as const));
    const fetch = vi.fn(async () => new Response(JSON.stringify(catalogBody), { status: 200 }));
    await createRemoteCommands({ signIn, fetch, projectPathOf: () => null })(ID, 'sess-1', 'claude');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, { pin?: string }];
    expect(url.startsWith('https://192.168.0.9:3333/api/commands')).toBe(true);
    expect(init.pin).toBe(pin);
  });

  it('a session with no folder asks for the catalog without one', async () => {
    const { fetch, commandsFor } = setup({ path: null });
    await commandsFor(ID, 'sess-1', 'codex');
    const [url] = fetch.mock.calls[0] as unknown as [string];
    expect(new URL(url).searchParams.has('projectPath')).toBe(false);
  });

  it('refuses a session that computer does not share, an unknown agent and a bad id, without signing in', async () => {
    const { signIn, fetch, commandsFor } = setup({ path: undefined });
    expect((await commandsFor(ID, 'sess-1', 'claude')).ok).toBe(false);
    expect((await commandsFor(ID, 'sess-1', 'opencode')).ok).toBe(false);
    expect((await commandsFor(ID, '../x', 'claude')).ok).toBe(false);
    expect(signIn).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('an offline computer, a refusal or a broken body gives no list', async () => {
    expect((await setup({ signIn: 'offline' }).commandsFor(ID, 'sess-1', 'claude')).ok).toBe(false);
    expect((await setup({ status: 403 }).commandsFor(ID, 'sess-1', 'claude')).ok).toBe(false);
    expect((await setup({ body: 'not json' }).commandsFor(ID, 'sess-1', 'claude')).ok).toBe(false);
  });

  it('a catalog past the size cap is dropped', async () => {
    const big = JSON.stringify({ entries: [], pad: 'x'.repeat(2_100_000) });
    expect(await setup({ body: big }).commandsFor(ID, 'sess-1', 'claude')).toEqual({ ok: false, reason: 'catalog too large' });
  });
});
