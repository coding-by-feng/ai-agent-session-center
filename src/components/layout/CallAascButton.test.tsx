// The header's 📞 Call AASC (Dec 9 2026): offered where a central can work, starts a call with no session (the Voice
// central), shows it live, ends it on a second click, and waits while Codex voice holds the microphone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/lib/voice/desktopCall', async (orig) => ({
  ...(await orig<typeof import('@/lib/voice/desktopCall')>()),
  pageCanCall: vi.fn(() => true),
}));

import CallAascButton from './CallAascButton';
import { pageCanCall } from '@/lib/voice/desktopCall';
import { useMcpStore } from '@/stores/mcpStore';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useAgentVoiceStore } from '@/stores/agentVoiceStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';

const start = vi.fn(async () => {});
const end = vi.fn();

beforeEach(() => {
  start.mockClear();
  end.mockClear();
  vi.mocked(pageCanCall).mockReturnValue(true);
  useMcpStore.setState({ available: true, centrals: new Map() });
  useSessionStore.setState({ sessions: new Map() });
  useAgentVoiceStore.setState({ codexOn: {} });
  useVoiceCallStore.setState({ phase: 'idle', target: null, start, end });
});
afterEach(() => {
  useVoiceCallStore.setState({ phase: 'idle', target: null });
  vi.unstubAllGlobals();
});

describe('CallAascButton', () => {
  it('starts a call with AASC itself: no session', () => {
    render(<CallAascButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Call AASC' }));
    expect(start).toHaveBeenCalledWith({ sessionId: null, title: 'AASC' });
  });

  it('is pressed while that call is live, and a second click ends it; a session call does not light it', () => {
    useVoiceCallStore.setState({ phase: 'live', target: { sessionId: null, title: 'AASC' } });
    const { rerender } = render(<CallAascButton />);
    const button = screen.getByRole('button', { name: 'End call with AASC' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(button);
    expect(end).toHaveBeenCalled();
    useVoiceCallStore.setState({ phase: 'live', target: { sessionId: 's1', title: 'KTS' } });
    rerender(<CallAascButton />);
    expect(screen.getByRole('button', { name: 'Call AASC' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('is not offered where a central cannot run or the page has no microphone', () => {
    useMcpStore.setState({ available: false });
    const { rerender } = render(<CallAascButton />);
    expect(screen.queryByRole('button')).toBeNull();
    useMcpStore.setState({ available: true });
    vi.mocked(pageCanCall).mockReturnValue(false);
    rerender(<CallAascButton />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('waits while Codex voice holds the microphone', () => {
    useAgentVoiceStore.setState({ codexOn: { 'term-9': true } });
    render(<CallAascButton />);
    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(start).not.toHaveBeenCalled();
  });
});

// Dec 16 2026: with several Global centrals running, a call asks which one answers.
describe('CallAascButton: choosing a Global', () => {
  const central = (centralId: string, name: string | null, cli: 'claude' | 'codex', createdAt: number, builtin?: 'global' | 'cleanup') => ({
    centralId, kind: 'global' as const, scopeRef: null, cli, sessionId: `s-${centralId}`, toolsets: [], createdAt, workerCount: 0, name,
    ...(builtin ? { builtin } : {}),
  });
  const card = (centralId: string, status = 'idle') =>
    ({ sessionId: `s-${centralId}`, status, terminalId: `t-${centralId}`, central: { centralId, kind: 'global', scopeRef: null } }) as unknown as Session;
  const run = (...rows: ReturnType<typeof central>[]) => {
    useMcpStore.getState().applyCentrals(rows);
    useSessionStore.setState({ sessions: new Map(rows.map((r) => [`s-${r.centralId}`, card(r.centralId)])) });
  };

  it('calls at once with one Global running (Cleanup does not count)', () => {
    run(central('g', null, 'codex', 1, 'global'), central('c', 'Cleanup', 'claude', 2, 'cleanup'));
    render(<CallAascButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Call AASC' }));
    expect(start).toHaveBeenCalledWith({ sessionId: null, title: 'AASC' });
  });

  it('with two running, lists them with the Voice central ticked; the pick is saved, then the call starts', async () => {
    run(central('g', null, 'codex', 1, 'global'), central('g2', 'Global 2', 'claude', 2));
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(JSON.stringify(init?.method === 'PUT' ? { success: true } : { success: true, data: { brainCentralId: 'g' } })));
    vi.stubGlobal('fetch', fetchMock);
    render(<CallAascButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Call AASC' }));
    expect(start).not.toHaveBeenCalled();
    const items = await screen.findAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual(['Global Central', 'Global 2']);
    await waitFor(() => expect(items[0]).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(items[1]);
    await waitFor(() => expect(start).toHaveBeenCalledWith({ sessionId: null, title: 'AASC' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/voice/settings', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ brainCentralId: 'g2' }) }));
  });

  it('starts no call when the pick could not be saved', async () => {
    run(central('g', null, 'codex', 1, 'global'), central('g2', 'Global 2', 'claude', 2));
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
      new Response('{}', { status: init?.method === 'PUT' ? 500 : 200 })));
    render(<CallAascButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Call AASC' }));
    fireEvent.click((await screen.findAllByRole('menuitemradio'))[1]);
    await new Promise((r) => setTimeout(r, 20));
    expect(start).not.toHaveBeenCalled();
  });

  it('a live call still ends on one click, with no menu', () => {
    run(central('g', null, 'codex', 1, 'global'), central('g2', 'Global 2', 'claude', 2));
    useVoiceCallStore.setState({ phase: 'live', target: { sessionId: null, title: 'AASC' } });
    render(<CallAascButton />);
    fireEvent.click(screen.getByRole('button', { name: 'End call with AASC' }));
    expect(end).toHaveBeenCalled();
  });
});
