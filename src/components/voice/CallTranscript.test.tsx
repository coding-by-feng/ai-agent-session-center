// CallTranscript.test.tsx — the CALL tab's chat (Dec 3 2026). The store is set directly: no microphone, peer or server.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import CallTranscript from './CallTranscript';
import { useVoiceCallStore } from '@/stores/voiceCallStore';

const TARGET = { sessionId: 's1', title: 'Content Central' };

beforeEach(() => {
  useVoiceCallStore.setState({
    phase: 'idle', target: null, callId: null, message: null, muted: false, startedAt: null, lines: [], sessionState: null, transcriptShown: false, lineDown: false, unsent: '',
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
    // Dec 9 2026: the session is working, so the thinking row comes last.
    expect(rows.map((r) => r.getAttribute('data-role'))).toEqual(['you', 'aasc', 'central', 'aasc']);
    expect(rows[3].getAttribute('data-thinking')).toBe('true');
    expect(within(rows[0]).getByText('You')).toBeTruthy();
    expect(within(rows[1]).getByText('AASC')).toBeTruthy();
    expect(within(rows[2]).getByText('Content Central')).toBeTruthy();
    expect(within(rows[2]).getByText('r2').tagName).toBe('STRONG');
    expect(rows.slice(0, 3).every((r) => r.querySelector('time'))).toBe(true);
    expect(screen.getByText(/^Live · 0:0\d · Working$/)).toBeTruthy();
  });

  // Dec 27 2026: the line to Google died while the screen still said Live.
  it('says Reconnecting, and what happens to what you say, while the line is down; Live again after', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), sessionState: 'working', lineDown: true, lines: [{ role: 'you', text: 'two floors', at: 1 }] });
    render(<CallTranscript />);
    expect(screen.getByText(/^Reconnecting · 0:0\d$/)).toBeTruthy();
    expect(screen.getByRole('status')).toHaveTextContent('Your last 30 seconds are kept');
    expect(screen.queryByText(/is working…/)).toBeNull();
    act(() => useVoiceCallStore.setState({ lineDown: false }));
    expect(screen.getByText(/^Live · 0:0\d · Working$/)).toBeTruthy();
    expect(screen.queryByText(/30 seconds/)).toBeNull();
  });

  it('shows what the busy session has not got yet', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), unsent: 'and move the ringtone', lines: [{ role: 'you', text: 'two floors', at: 1 }] });
    render(<CallTranscript />);
    expect(screen.getByRole('status')).toHaveTextContent('Not sent yet: and move the ringtone');
    act(() => useVoiceCallStore.setState({ unsent: '' }));
    expect(screen.queryByText(/Not sent yet/)).toBeNull();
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


// Dec 9 2026: the session at work shows as a thinking row and a pulsing status dot.
describe('CallTranscript while the session works', () => {
  const lines = [{ role: 'you' as const, text: 'run the tests', at: 1 }];
  // The tests above leave Pause on: start each from an unpaused, unmuted call.
  beforeEach(() => { useVoiceCallStore.setState({ muted: false, paused: false }); });

  it('adds a "… is working" row last and marks the status, only while live, unmuted, unpaused and working', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), sessionState: 'working', lines });
    const { rerender } = render(<CallTranscript />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('Content Central is working…');
    expect(screen.getByText(/· Working$/).getAttribute('data-thinking')).toBe('true');

    for (const change of [{ sessionState: 'idle' as const }, { sessionState: 'working' as const, muted: true }, { muted: false, paused: true }, { paused: false, phase: 'ended' as const }]) {
      useVoiceCallStore.setState(change);
      rerender(<CallTranscript />);
      expect(screen.queryByText('Content Central is working…')).toBeNull();
    }
  });

  it('shows the row even before anything was said, instead of the "Talk now" hint', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), sessionState: 'working', lines: [] });
    render(<CallTranscript />);
    expect(screen.queryByText(/Talk now/)).toBeNull();
    expect(screen.getByText('Content Central is working…')).toBeTruthy();
  });
});
