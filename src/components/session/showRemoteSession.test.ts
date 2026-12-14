// Where a paired computer's session opens (Dec 3 2026): this window's panel with the relay, its own window without.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const openWindow = vi.hoisted(() => vi.fn());
vi.mock('./openRemoteSession', () => ({ openRemoteSession: openWindow }));

import { showRemoteSession } from './showRemoteSession';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useUiStore } from '@/stores/uiStore';

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';

describe('showRemoteSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useRemoteViewStore.setState({ shown: null });
  });
  afterEach(() => {
    delete (window as { electronAPI?: unknown }).electronAPI;
  });

  it('with the relay (desktop Full): shows it in this window and brings a minimized panel back', () => {
    window.electronAPI = { remotes: { relay: {} } } as unknown as typeof window.electronAPI;
    useUiStore.setState({ detailPanelMinimized: true });
    showRemoteSession(ID, 'Studio', 's1');
    expect(useRemoteViewStore.getState().shown).toEqual({ computerId: ID, computerName: 'Studio', sessionId: 's1' });
    expect(useUiStore.getState().detailPanelMinimized).toBe(false);
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('without it (a Client, an older preload): opens that computer\'s window as before', () => {
    window.electronAPI = { remotes: {} } as unknown as typeof window.electronAPI;
    showRemoteSession(ID, 'Studio', 's1');
    expect(openWindow).toHaveBeenCalledWith(ID, 'Studio', 's1');
    expect(useRemoteViewStore.getState().shown).toBeNull();
  });
});
