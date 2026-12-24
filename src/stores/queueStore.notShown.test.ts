// queueStore.notShown.test.ts — a phone's old queue of a session that is no longer shared with it (Dec 24 2026).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/types';
import { useQueueStore, type QueueItem } from './queueStore';
import { useSessionStore } from './sessionStore';
import { useWsStore } from './wsStore';

const item = (sessionId: string): QueueItem => ({ id: 1, sessionId, text: 'old', position: 0, createdAt: 1 });
const queue = (id: string) => useQueueStore.getState().queues.get(id);

/** The Mac: knows no queue for this device, and answers 404 to a save. */
function stubMac() {
  const puts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      puts.push(url);
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    }
    return { ok: true, status: 200, json: async () => ({ queues: [] }) };
  }));
  return puts;
}

beforeEach(() => {
  vi.useFakeTimers();
  useSessionStore.setState({ sessions: new Map() });
  useWsStore.setState({ snapshotReceived: false });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a queue the Mac refuses because it no longer shows the session', () => {
  it('goes once the session list says it isn’t there, and is never offered again', async () => {
    const puts = stubMac();
    useQueueStore.setState({ queues: new Map([['hidden-1', [item('hidden-1')]]]) });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(puts).toEqual(['/api/sessions/hidden-1/queue']);
    // The list of sessions hasn't come yet: nothing is known.
    expect(queue('hidden-1')).toHaveLength(1);
    useWsStore.getState().setSnapshotReceived(true);
    expect(queue('hidden-1')).toBeUndefined();
    await useQueueStore.getState().syncFromServer();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(puts).toHaveLength(1);
  });

  it('stays while its card is here: a session can be missing for a moment after the Mac’s restart', async () => {
    stubMac();
    useSessionStore.setState({ sessions: new Map([['here-1', { sessionId: 'here-1' } as Session]]) });
    useWsStore.setState({ snapshotReceived: true });
    useQueueStore.setState({ queues: new Map([['here-1', [item('here-1')]]]) });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(queue('here-1')).toHaveLength(1);
  });
});
