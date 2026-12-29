import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '@/types';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { closeSessionPanel, coversPage, isSessionPanelOpen, useSessionPanelOpen } from './useSessionPanelOpen';

const s1 = { sessionId: 's1', status: 'idle' } as Session;
const both = () => { const { result } = renderHook(() => useSessionPanelOpen()); expect(isSessionPanelOpen()).toBe(result.current); return result; };

describe('useSessionPanelOpen', () => {
  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map([['s1', s1]]), selectedSessionId: null });
    useUiStore.setState({ detailPanelMinimized: false });
    useRemoteViewStore.setState({ shown: null });
  });

  it('is open for a selected session, and not when nothing is selected or the panel is minimized', () => {
    expect(both().current).toBe(false);
    useSessionStore.setState({ selectedSessionId: 's1' });
    expect(both().current).toBe(true);
    useUiStore.setState({ detailPanelMinimized: true });
    expect(both().current).toBe(false);
  });

  it('closes when a snapshot no longer has the selected session', () => {
    useSessionStore.setState({ selectedSessionId: 's1' });
    const open = both();
    act(() => useSessionStore.getState().setSessions(new Map()));
    expect(useSessionStore.getState().selectedSessionId).toBe('s1');
    expect(open.current).toBe(false);
    expect(isSessionPanelOpen()).toBe(false);
  });

  it("stays open while another computer's session is shown over a selection that is gone", () => {
    useSessionStore.setState({ selectedSessionId: 's1', sessions: new Map() });
    useRemoteViewStore.setState({ shown: { computerId: 'c', computerName: 'Air', sessionId: 'x' } });
    expect(both().current).toBe(true);
  });

  it("covers the page with another computer's session when none here is selected, until the panel is closed", () => {
    useRemoteViewStore.setState({ shown: { computerId: 'c', computerName: 'Air', sessionId: 'x' } });
    expect(both().current).toBe(false);
    expect(coversPage()).toBe(true);
    closeSessionPanel();
    expect(useRemoteViewStore.getState().shown).toBeNull();
    expect(coversPage()).toBe(false);
  });
});
