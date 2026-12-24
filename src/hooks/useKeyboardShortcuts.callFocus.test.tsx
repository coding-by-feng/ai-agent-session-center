/**
 * While the calls focus panel covers the window (Dec 24 2026, code review), the shortcuts that switch the session
 * behind it do nothing: `[`, `]` and Alt+⌘+1…9 would change the hidden detail panel's session.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { useUiStore } from '@/stores/uiStore';
import { useSessionStore } from '@/stores/sessionStore';
import { isMac } from '@/lib/shortcutKeys';
import type { Session } from '@/types';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

function Harness() {
  useKeyboardShortcuts();
  return null;
}

const press = (init: KeyboardEventInit) => act(() => {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
});

const mk = (id: string, status: string, at: number): Session =>
  ({ sessionId: id, title: id, projectName: 'p', status, lastActivityAt: at, events: [], promptHistory: [] } as unknown as Session);

beforeEach(() => {
  useUiStore.setState({ activeModal: null, detailPanelMinimized: false, callFocusOpen: false });
  const list = [mk('a', 'idle', 1), mk('b', 'waiting', 3), mk('c', 'idle', 2)];
  useSessionStore.setState({ sessions: new Map(list.map((s) => [s.sessionId, s])), selectedSessionId: 'a', previousSessionId: 'c' });
});

describe('session shortcuts under the calls focus panel', () => {
  it('without the panel, ] and [ switch as before (the check is live)', () => {
    render(<Harness />);
    press({ key: ']', code: 'BracketRight' });
    expect(useSessionStore.getState().selectedSessionId).toBe('b');
  });

  it('with it open, ], [ and Alt+⌘+1 leave the session alone', () => {
    useUiStore.setState({ callFocusOpen: true });
    render(<Harness />);
    press({ key: ']', code: 'BracketRight' });
    press({ key: '[', code: 'BracketLeft' });
    press({ key: '1', code: 'Digit1', altKey: true, ...(isMac ? { metaKey: true } : { ctrlKey: true }) });
    expect(useSessionStore.getState().selectedSessionId).toBe('a');
  });
});
