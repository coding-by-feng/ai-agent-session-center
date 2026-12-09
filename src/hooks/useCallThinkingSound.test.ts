// useCallThinkingSound.test.ts — a call's thinking tick and "done" chime (Dec 9 2026). No audio: the env is a fake.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { CALL_TICK_MS, CALL_TICK_QUIET_MS, useCallThinkingSound, type CallSoundEnv } from './useCallThinkingSound';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useCallSoundsStore } from '@/stores/callSoundsStore';
import { callThinking, finishedThinking } from '@/lib/voice/callStatus';

const TARGET = { sessionId: 's1', title: 'KTS review' };

function setup() {
  const played: string[] = [];
  const env: CallSoundEnv = { play: (n) => played.push(n), now: () => Date.now() };
  const hook = renderHook(() => useCallThinkingSound(env));
  return { played, hook };
}

beforeEach(() => {
  vi.useFakeTimers();
  useCallSoundsStore.setState({ on: true });
  useVoiceCallStore.setState({ phase: 'live', target: TARGET, muted: false, paused: false, startedAt: Date.now(), lines: [], sessionState: 'idle' });
});
afterEach(() => { vi.useRealTimers(); });

describe('callThinking / finishedThinking', () => {
  const live = { phase: 'live' as const, muted: false, paused: false, sessionState: 'working' as const };
  it('is on only for a live, unmuted, unpaused call whose session works', () => {
    expect(callThinking(live)).toBe(true);
    expect(callThinking({ ...live, muted: true })).toBe(false);
    expect(callThinking({ ...live, paused: true })).toBe(false);
    expect(callThinking({ ...live, phase: 'ended' })).toBe(false);
    expect(callThinking({ ...live, sessionState: 'idle' })).toBe(false);
  });
  it('finishes only on working → idle / needs you with the call still on', () => {
    expect(finishedThinking(live, { ...live, sessionState: 'idle' })).toBe(true);
    expect(finishedThinking(live, { ...live, sessionState: 'needs_you' })).toBe(true);
    expect(finishedThinking(live, { ...live, sessionState: 'offline' })).toBe(false);
    expect(finishedThinking(live, { ...live, muted: true })).toBe(false);
    expect(finishedThinking(live, { ...live, paused: true })).toBe(false);
    expect(finishedThinking(live, { ...live, phase: 'ended', sessionState: 'idle' })).toBe(false);
    expect(finishedThinking({ ...live, sessionState: 'idle' }, { ...live, sessionState: 'idle' })).toBe(false);
  });
});

describe('useCallThinkingSound', () => {
  it('ticks every few seconds while working, then chimes once when the session stops', () => {
    const { played } = setup();
    act(() => { useVoiceCallStore.setState({ sessionState: 'working' }); });
    act(() => { vi.advanceTimersByTime(CALL_TICK_MS * 2); });
    expect(played).toEqual(['thinkTick', 'thinkTick']);
    act(() => { useVoiceCallStore.setState({ sessionState: 'idle' }); });
    act(() => { vi.advanceTimersByTime(CALL_TICK_MS * 2); });
    expect(played).toEqual(['thinkTick', 'thinkTick', 'doneChime']);
  });

  it('skips a tick while someone just spoke', () => {
    const { played } = setup();
    act(() => { useVoiceCallStore.setState({ sessionState: 'working' }); });
    act(() => { vi.advanceTimersByTime(CALL_TICK_MS - CALL_TICK_QUIET_MS / 2); });
    act(() => { useVoiceCallStore.setState({ lines: [{ role: 'aasc', text: 'Working on it.', at: Date.now() }] }); });
    act(() => { vi.advanceTimersByTime(CALL_TICK_QUIET_MS / 2); });
    expect(played).toEqual([]);
    act(() => { vi.advanceTimersByTime(CALL_TICK_MS); });
    expect(played).toEqual(['thinkTick']);
  });

  it('goes silent with no chime on mute, pause or end', () => {
    for (const change of [{ muted: true }, { paused: true }, { phase: 'ended' as const }]) {
      useVoiceCallStore.setState({ phase: 'live', muted: false, paused: false, sessionState: 'working' });
      const { played, hook } = setup();
      act(() => { useVoiceCallStore.setState(change); });
      act(() => { vi.advanceTimersByTime(CALL_TICK_MS * 3); });
      expect(played).toEqual([]);
      hook.unmount();
    }
  });

  it('plays nothing with call sounds off', () => {
    useCallSoundsStore.setState({ on: false });
    const { played } = setup();
    act(() => { useVoiceCallStore.setState({ sessionState: 'working' }); });
    act(() => { vi.advanceTimersByTime(CALL_TICK_MS * 2); });
    act(() => { useVoiceCallStore.setState({ sessionState: 'idle' }); });
    expect(played).toEqual([]);
  });
});
