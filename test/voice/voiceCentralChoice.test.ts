// test/voice/voiceCentralChoice.test.ts — plan D15 (Dec 19 2026): a phone picks which Global session answers
// Call AASC, through the real voice router and phone allow-list. A remote device sees and picks only the
// centrals the wiring offers it (shared ones); anything else is a 404 and the setting is untouched.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createVoiceRouter, type VoiceCentralChoice, type VoiceRouterDeps } from '../../server/voice/voiceRouter.js';
import { phoneRuleFor } from '../../server/mobile/phoneProfile.js';

const ALL: VoiceCentralChoice[] = [
  { centralId: 'g-shared', title: 'Global · shared', running: true },
  { centralId: 'g-private', title: 'Global · private', running: true },
];

function app(local: boolean, over: Partial<VoiceRouterDeps> = {}) {
  let settings = { apiKey: null as string | null, voice: 'marin', brainCentralId: 'g-private' as string | null, language: 'auto' as const, vocabularyFromPrompts: true };
  const saveSettings = vi.fn((patch: Partial<typeof settings>) => { settings = { ...settings, ...patch }; return settings; });
  const deps: VoiceRouterDeps = {
    isLocal: () => local,
    callerKey: () => '',
    settings: () => settings as never,
    saveSettings: saveSettings as never,
    brain: () => ({ state: 'ready', centralId: null, title: null, shared: false }),
    startCall: vi.fn(),
    endCall: vi.fn(() => true),
    activeCall: () => null,
    transcribe: vi.fn(async () => ''),
    centralChoices: (isLocal) => (isLocal ? ALL : ALL.filter((c) => c.centralId === 'g-shared')),
    ...over,
  };
  const a = express();
  a.use(express.json());
  a.use('/api', createVoiceRouter(deps));
  return { a, saveSettings, get: () => settings };
}

async function call(a: express.Express, method: string, path: string, body?: unknown) {
  const server = createServer(a);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as { data?: { centrals?: VoiceCentralChoice[]; chosen?: string | null } } };
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

describe('who answers Call AASC (plan D15)', () => {
  it('is open to a paired phone', () => {
    expect(phoneRuleFor('GET', '/voice/centrals')).toBe('allow');
    expect(phoneRuleFor('PUT', '/voice/brain')).toBe('allow');
    expect(phoneRuleFor('PUT', '/voice/settings')).toBeNull();
  });

  it('a remote device lists only shared centrals, and does not learn a private choice', async () => {
    const { a } = app(false);
    const res = await call(a, 'GET', '/voice/centrals');
    expect(res.body.data?.centrals?.map((c) => c.centralId)).toEqual(['g-shared']);
    expect(res.body.data?.chosen).toBeNull();
  });

  it('a remote device picks a shared central; a private one is refused and nothing is saved', async () => {
    const { a, saveSettings, get } = app(false);
    expect((await call(a, 'PUT', '/voice/brain', { centralId: 'g-private' })).status).toBe(404);
    expect((await call(a, 'PUT', '/voice/brain', { centralId: 'nope' })).status).toBe(404);
    expect((await call(a, 'PUT', '/voice/brain', { centralId: 'g-shared', apiKey: 'x' })).status).toBe(400);
    expect(saveSettings).not.toHaveBeenCalled();
    const ok = await call(a, 'PUT', '/voice/brain', { centralId: 'g-shared' });
    expect(ok.status).toBe(200);
    expect(saveSettings).toHaveBeenCalledWith({ brainCentralId: 'g-shared' });
    expect(get().brainCentralId).toBe('g-shared');
  });

  it('this Mac sees every Global central and the current choice', async () => {
    const res = await call(app(true).a, 'GET', '/voice/centrals');
    expect(res.body.data).toEqual({ centrals: ALL, chosen: 'g-private' });
  });

  it('an older wiring with no choices answers 404', async () => {
    const { a } = app(false, { centralChoices: undefined });
    expect((await call(a, 'GET', '/voice/centrals')).status).toBe(404);
    expect((await call(a, 'PUT', '/voice/brain', { centralId: 'g-shared' })).status).toBe(404);
  });
});
