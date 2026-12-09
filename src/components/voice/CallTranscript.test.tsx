// CallTranscript.test.tsx — the CALL tab's chat (Dec 3 2026). The store is set directly: no microphone, peer or server.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import CallTranscript from './CallTranscript';
import { useVoiceCallStore } from '@/stores/voiceCallStore';

const TARGET = { sessionId: 's1', title: 'Content Central' };

beforeEach(() => {
  useVoiceCallStore.setState({
    phase: 'idle', target: null, callId: null, message: null, muted: false, startedAt: null, lines: [], sessionState: null, transcriptShown: false,
  });
});

describe('CallTranscript', () => {
  it('draws every line as a bubble with its speaker and side, and the reply’s screen part as Markdown', () => {
    useVoiceCallStore.setState({
      phase: 'live', target: TARGET, startedAt: Date.now(), sessionState: 'working',
      lines: [
        { role: 'you', text: 'package EV-002 r2', at: 1_000 },
        { role: 'aasc', text: 'Asking Content Central.', at: 2_000 },
        { role: 'central', text: 'Packaging now.', screen: '**r2** is `ready`', at: 3_000 },
      ],
    });
    render(<CallTranscript />);
    const list = screen.getByRole('list', { name: 'Transcript' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-role'))).toEqual(['you', 'aasc', 'central']);
    expect(within(rows[0]).getByText('You')).toBeTruthy();
    expect(within(rows[1]).getByText('AASC')).toBeTruthy();
    expect(within(rows[2]).getByText('Content Central')).toBeTruthy();
    expect(within(rows[2]).getByText('r2').tagName).toBe('STRONG');
    expect(rows.every((r) => r.querySelector('time'))).toBe(true);
    expect(screen.getByText(/^Live · 0:0\d · Working$/)).toBeTruthy();
  });

  it('tells the store it is showing, and stops when it goes', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now() });
    const { unmount } = render(<CallTranscript />);
    expect(useVoiceCallStore.getState().transcriptShown).toBe(true);
    unmount();
    expect(useVoiceCallStore.getState().transcriptShown).toBe(false);
  });

  it('says what to do before anything is said, and that nothing was said on an ended call', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now() });
    const { unmount } = render(<CallTranscript />);
    expect(screen.getByText(/Talk now/)).toBeTruthy();
    unmount();
    useVoiceCallStore.setState({ phase: 'ended' });
    render(<CallTranscript />);
    expect(screen.getByText('Nothing was said on this call.')).toBeTruthy();
    expect(screen.getByText('Call ended')).toBeTruthy();
  });
});

// Dec 8 2026: the transcript outlives the call; Close here drops it.
describe('CallTranscript after the call', () => {
  it('a finished call keeps its lines and offers Close, which drops the call; a live one has no Close', () => {
    const clearCall = vi.fn();
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), lines: [{ role: 'you', text: 'hi', at: 1 }], clearCall });
    const { rerender } = render(<CallTranscript />);
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    useVoiceCallStore.setState({ phase: 'ended', panelClosed: true });
    rerender(<CallTranscript />);
    expect(screen.getByText('hi')).toBeTruthy();
    screen.getByRole('button', { name: 'Close' }).click();
    expect(clearCall).toHaveBeenCalled();
  });

  it('says Paused while the call is paused', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), paused: true, lines: [] });
    render(<CallTranscript />);
    expect(screen.getByText(/^Paused · /)).toBeTruthy();
  });
});

