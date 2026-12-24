// CallTranscript.calls.test.tsx — with several calls, each session's CALL tab shows its own call only (Dec 24 2026).
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import CallTranscript from './CallTranscript';
import { useVoiceCallStore, resetVoiceCallsForTests, type DesktopCall } from '@/stores/voiceCallStore';

const call = (key: string, sessionId: string, over: Partial<DesktopCall>): DesktopCall => ({
  key, callId: key, target: { sessionId, title: sessionId }, phase: 'live', message: null, muted: false, paused: false,
  pausedAt: null, startedAt: Date.now(), lines: [], sessionState: null, waiting: null, centralId: null, added: [], endedAt: null,
  panelClosed: false, changedAt: 0, ...over,
});

afterEach(() => resetVoiceCallsForTests());

describe('CallTranscript with several calls', () => {
  it('shows its session’s lines and state, not the current call’s', () => {
    useVoiceCallStore.setState({
      calls: {
        a: call('a', 's-a', { paused: true, lines: [{ role: 'you', text: 'run the api tests', at: 1 }] }),
        b: call('b', 's-b', { lines: [{ role: 'you', text: 'fix the build', at: 2 }] }),
      },
      currentKey: 'b',
    });
    render(<CallTranscript sessionId="s-a" />);
    expect(screen.getByText('run the api tests')).toBeTruthy();
    expect(screen.queryByText('fix the build')).toBeNull();
    expect(screen.getByText(/^Paused · /)).toBeTruthy();
    // Not the current call: the corner panel keeps its own latest line.
    expect(useVoiceCallStore.getState().transcriptShown).toBe(false);
  });
});
