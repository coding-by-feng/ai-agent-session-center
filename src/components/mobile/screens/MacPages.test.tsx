// More → Your Mac (Dec 24 2026): the Mac's settings and its central sessions, with Full control open.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ALERT_CONFIG } from '@/lib/attention';

vi.mock('../FullControlCard', () => ({ FullControlGate: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import MacSettingsScreen from './MacSettingsScreen';
import CentralsScreen from './CentralsScreen';

const sent: { method: string; url: string; body: unknown }[] = [];
let answers: Record<string, unknown>;
let refuse = false;
const central = {
  centralId: 'c1', kind: 'global', scopeRef: null, sessionId: 's1', cli: 'claude', builtin: 'global', name: null,
  toolsets: ['sessions'], workerCount: 0, createdAt: 1,
};

beforeEach(() => {
  sent.length = 0;
  refuse = false;
  answers = {
    '/api/config/keep-awake': { data: { mode: 'off' } },
    '/api/session-sleep-setting': { ok: true, idleMinutes: 0 },
    '/api/cli-update-restart-setting': { ok: true, enabled: false },
    '/api/alert-levels': { ok: true, config: DEFAULT_ALERT_CONFIG },
    '/api/voice/settings': { success: true, data: { configured: true, dictationConfigured: false, voice: 'Kore', language: 'auto', vocabularyFromPrompts: true } },
    '/api/central-sessions-setting': { ok: true, enabled: true, nextStart: true },
    '/api/every-session-setting': { ok: true, enabled: true, reach: 'project' },
    '/api/mcp/centrals': { centrals: [central] },
    '/api/mcp/grants': { grants: [{ centralId: 'c1', tool: 'session_kill', centralName: 'Global' }] },
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    if (method !== 'GET') sent.push({ method, url, body: JSON.parse(String(init.body)) });
    if (method !== 'GET' && refuse) return new Response(JSON.stringify({ error: 'No' }), { status: 400 });
    return new Response(JSON.stringify(answers[url] ?? { ok: true }), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('Mac settings', () => {
  it('changes one with the Mac’s own request, and puts it back when refused', async () => {
    render(<MacSettingsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep awake, Off' }));
    answers['/api/config/keep-awake'] = { data: { mode: 'busy' } };
    fireEvent.click(await screen.findByRole('button', { name: 'While an agent is busy' }));
    expect(await screen.findByRole('button', { name: 'Keep awake, While an agent is busy' })).toBeTruthy();
    expect(sent).toEqual([{ method: 'POST', url: '/api/config/keep-awake', body: { mode: 'busy' } }]);
    refuse = true;
    fireEvent.click(screen.getByRole('switch', { name: /Restart after an update/ }));
    await waitFor(() => expect(screen.getByRole('switch', { name: /Restart after an update/ }).getAttribute('aria-checked')).toBe('false'));
  });

  it('saves the whole alert table with one output changed', async () => {
    render(<MacSettingsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /^Quiet/ }));
    fireEvent.click(await screen.findByRole('switch', { name: 'Phone push' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    const { silent, quiet, normal } = DEFAULT_ALERT_CONFIG.levels;
    expect(sent[0]).toMatchObject({ method: 'PUT', url: '/api/alert-levels', body: { defaultLevel: 'normal', levels: { silent, quiet: { ...quiet, push: true }, normal } } });
  });

  it('shows whether a key is set, with nothing to change it', async () => {
    render(<MacSettingsScreen />);
    const row = (await screen.findByText('Key for calls')).closest('li')!;
    expect(within(row).getByText('Set')).toBeTruthy();
    expect(within(row).queryByRole('button')).toBeNull();
  });
});

describe('Central sessions', () => {
  it('stops one after asking, takes a permission back, and starts another', async () => {
    render(<CentralsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop Global' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(sent).toContainEqual({ method: 'POST', url: '/api/sessions/s1/kill', body: { confirm: true } }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove session_kill for Global' }));
    await waitFor(() => expect(sent).toContainEqual({ method: 'DELETE', url: '/api/mcp/grants', body: { centralId: 'c1', tool: 'session_kill' } }));
    fireEvent.click(await screen.findByRole('button', { name: /Another Global/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Codex' }));
    await waitFor(() => expect(sent).toContainEqual({ method: 'POST', url: '/api/mcp/builtin/global/another', body: { another: true, cli: 'codex' } }));
  });

  it('offers Agenda with Claude only, and says a restart is needed after a switch', async () => {
    render(<CentralsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /^Agenda/ }));
    expect(await screen.findByRole('button', { name: 'Claude' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Codex' })).toBeNull();
    answers['/api/central-sessions-setting'] = { ok: true, enabled: true, nextStart: false };
    fireEvent.click(screen.getByRole('switch', { name: 'Central sessions', hidden: true }));
    expect(await screen.findByText('Restart AASC on your Mac to turn them off.')).toBeTruthy();
  });

  // Dec 28 2026: "Allow without asking" is turned on only on the Mac; a phone shows it and may turn it off.
  it('shows “Allow without asking”, and only turns it off', async () => {
    answers['/api/every-session-setting'] = { ok: true, enabled: true, reach: 'project', allowWithoutAsking: false };
    const { unmount } = render(<CentralsScreen />);
    expect(await screen.findByText('Turn this on at your Mac')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /Allow without asking/ })).toBeNull();
    unmount();
    answers['/api/every-session-setting'] = { ok: true, enabled: true, reach: 'all', allowWithoutAsking: true };
    render(<CentralsScreen />);
    const on = await screen.findByRole('switch', { name: /Allow without asking/ });
    expect(screen.getByText(/kill any session on your Mac/)).toBeTruthy();
    answers['/api/every-session-setting'] = { ok: true, enabled: true, reach: 'project', allowWithoutAsking: false };
    fireEvent.click(on);
    await waitFor(() => expect(sent).toContainEqual({ method: 'PUT', url: '/api/every-session-setting', body: { allowWithoutAsking: false } }));
    expect(await screen.findByText('Turn this on at your Mac')).toBeTruthy();
  });
});
