import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAgentVoice } from './useAgentVoice';
import { CLAUDE_TALK_MAX_MS, CLAUDE_TALK_REPEAT_MS, CODEX_VOICE_ENTER_MS } from '@/lib/agentVoice';
import { useAgentVoiceStore } from '@/stores/agentVoiceStore';

describe('useAgentVoice', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAgentVoiceStore.setState({ codexOn: {} });
  });
  afterEach(() => vi.useRealTimers());

  it('hold: writes Space at once and at key-repeat cadence until released', () => {
    const send = vi.fn();
    const { result } = renderHook(() => useAgentVoice('hold', 't1', send));
    act(() => result.current.start());
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith(' ');
    expect(result.current.active).toBe(true);
    act(() => { vi.advanceTimersByTime(CLAUDE_TALK_REPEAT_MS * 4); });
    expect(send).toHaveBeenCalledTimes(5);
    act(() => result.current.stop());
    expect(result.current.active).toBe(false);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('hold: a second press while held does not start a second stream', () => {
    const send = vi.fn();
    const { result } = renderHook(() => useAgentVoice('hold', 't1', send));
    act(() => { result.current.start(); result.current.start(); });
    act(() => { vi.advanceTimersByTime(CLAUDE_TALK_REPEAT_MS); });
    expect(send).toHaveBeenCalledTimes(2);
    act(() => result.current.stop());
  });

  it('toggle: /voice then /voice stop, each with its Enter as a separate, later write', () => {
    const send = vi.fn();
    const { result } = renderHook(() => useAgentVoice('toggle', 't1', send));
    const sent = () => send.mock.calls.map((c) => c[0]);
    act(() => result.current.toggle());
    expect(sent()).toEqual(['/voice']);
    expect(result.current.active).toBe(true);
    // A second click before the Enter must not type into the same line.
    act(() => result.current.toggle());
    expect(sent()).toEqual(['/voice']);
    act(() => { vi.advanceTimersByTime(CODEX_VOICE_ENTER_MS); });
    expect(sent()).toEqual(['/voice', '\r']);
    act(() => result.current.toggle());
    act(() => { vi.advanceTimersByTime(CODEX_VOICE_ENTER_MS); });
    expect(sent()).toEqual(['/voice', '\r', '/voice stop', '\r']);
    expect(result.current.active).toBe(false);
  });

  it('toggle: the pending Enter never reaches another terminal, nor a question Codex asks meanwhile', () => {
    const send = vi.fn();
    const { result, rerender } = renderHook(({ id, ok }) => useAgentVoice('toggle', id, send, ok), { initialProps: { id: 't1', ok: true } });
    act(() => result.current.toggle());
    rerender({ id: 't2', ok: true });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => result.current.toggle());
    rerender({ id: 't2', ok: false });
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => result.current.toggle());
    expect(send.mock.calls.map((c) => c[0])).toEqual(['/voice', '/voice']);
    // It never ran, so the next click starts it.
    expect(result.current.active).toBe(false);
  });

  it('each kind ignores the other kind\'s control', () => {
    const send = vi.fn();
    const hold = renderHook(() => useAgentVoice('hold', 't1', send));
    act(() => hold.result.current.toggle());
    const toggle = renderHook(() => useAgentVoice('toggle', 't1', send));
    act(() => toggle.result.current.start());
    expect(send).not.toHaveBeenCalled();
  });

  it('switching terminal ends a hold, and a new terminal\'s Codex voice starts off', () => {
    const send = vi.fn();
    const { result, rerender } = renderHook(({ id, kind }) => useAgentVoice(kind, id, send), {
      initialProps: { id: 't1', kind: 'hold' as 'hold' | 'toggle' },
    });
    act(() => result.current.start());
    rerender({ id: 't2', kind: 'hold' });
    expect(result.current.active).toBe(false);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(send).toHaveBeenCalledTimes(1);

    rerender({ id: 't2', kind: 'toggle' });
    act(() => result.current.toggle());
    rerender({ id: 't3', kind: 'toggle' });
    act(() => result.current.toggle());
    expect(send).toHaveBeenLastCalledWith('/voice');
  });

  // Dec 3 2026: on a Codex still listening, switching session and back showed 🎙 off, and its next click typed
  // `/voice` again instead of `/voice stop`.
  it('toggle: a Codex still listening shows on after switching session and back, and the next click stops it', () => {
    const send = vi.fn();
    const { result, rerender, unmount } = renderHook(({ id }) => useAgentVoice('toggle', id, send), { initialProps: { id: 't1' } });
    act(() => result.current.toggle());
    act(() => { vi.advanceTimersByTime(CODEX_VOICE_ENTER_MS); });
    rerender({ id: 't2' });
    expect(result.current.active).toBe(false);
    rerender({ id: 't1' });
    expect(result.current.active).toBe(true);
    // Remounted too (the panel closed and opened again).
    unmount();
    const again = renderHook(() => useAgentVoice('toggle', 't1', send));
    expect(again.result.current.active).toBe(true);
    act(() => again.result.current.toggle());
    expect(send).toHaveBeenLastCalledWith('/voice stop');
    expect(useAgentVoiceStore.getState().codexOn).toEqual({});
  });

  it('unmount stops a held stream', () => {
    const send = vi.fn();
    const { result, unmount } = renderHook(() => useAgentVoice('hold', 't1', send));
    act(() => result.current.start());
    unmount();
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  describe('a hold nobody is holding stops itself', () => {
    const begin = (canTalk = true) => {
      const send = vi.fn();
      const hook = renderHook(({ ok }) => useAgentVoice('hold', 't1', send, ok), { initialProps: { ok: canTalk } });
      act(() => hook.result.current.start());
      return { ...hook, send };
    };
    const expectStopped = ({ result, send }: ReturnType<typeof begin>) => {
      expect(result.current.active).toBe(false);
      const n = send.mock.calls.length;
      act(() => { vi.advanceTimersByTime(1000); });
      expect(send).toHaveBeenCalledTimes(n);
    };
    const key = (target: Element, k: string) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
    let term: HTMLElement;
    beforeEach(() => {
      term = document.createElement('div');
      term.className = 'xterm';
      document.body.append(term);
    });
    afterEach(() => term.remove());

    it('when Claude asks something, and it does not start then', () => {
      const h = begin();
      h.rerender({ ok: false });
      expectStopped(h);
      act(() => h.result.current.start());
      expectStopped(h);
    });

    it('when a key is typed in the terminal, but not for a modifier or a key elsewhere', () => {
      const h = begin();
      key(term, 'Shift');
      key(document.body, 'a');
      expect(h.result.current.active).toBe(true);
      key(term, 'a');
      expectStopped(h);
    });

    it('when the window is hidden', () => {
      const h = begin();
      const spy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      spy.mockRestore();
      expectStopped(h);
    });

    it('after the longest listen', () => {
      const h = begin();
      act(() => { vi.advanceTimersByTime(CLAUDE_TALK_MAX_MS); });
      expectStopped(h);
    });
  });
});
