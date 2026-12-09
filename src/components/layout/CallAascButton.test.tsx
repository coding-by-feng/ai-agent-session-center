// The header's 📞 Call AASC (Dec 9 2026): offered where a central can work, starts a call with no session (the Voice
// central), shows it live, ends it on a second click, and waits while Codex voice holds the microphone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/lib/voice/desktopCall', async (orig) => ({
  ...(await orig<typeof import('@/lib/voice/desktopCall')>()),
  pageCanCall: vi.fn(() => true),
}));

import CallAascButton from './CallAascButton';
import { pageCanCall } from '@/lib/voice/desktopCall';
import { useMcpStore } from '@/stores/mcpStore';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useAgentVoiceStore } from '@/stores/agentVoiceStore';

const start = vi.fn(async () => {});
const end = vi.fn();

beforeEach(() => {
  start.mockClear();
  end.mockClear();
  vi.mocked(pageCanCall).mockReturnValue(true);
  useMcpStore.setState({ available: true });
  useAgentVoiceStore.setState({ codexOn: {} });
  useVoiceCallStore.setState({ phase: 'idle', target: null, start, end });
});
afterEach(() => useVoiceCallStore.setState({ phase: 'idle', target: null }));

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
