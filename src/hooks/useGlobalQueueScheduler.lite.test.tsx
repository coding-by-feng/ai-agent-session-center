/**
 * Auto-resume sends into a session on its own, and its switch is in QUEUE. Lite always shows QUEUE, so it
 * behaves as Full does: the switch decides. Driven through the real hook, against a pretend Mac.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';

const edition = vi.hoisted(() => ({ lite: true }));
vi.mock('@/lib/edition', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/edition')>()),
  get IS_LITE() { return edition.lite; },
}));
vi.mock('@/stores/presenceStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/presenceStore')>()),
  firesQueue: () => true,
}));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import { createFakeMac, type FakeMac } from './fakeMac.fixtures';
import { useGlobalQueueScheduler } from './useGlobalQueueScheduler';
import { DEFAULT_RESUME_PROMPT } from '@/lib/resumeWatchdog';
import { useSessionStore } from '@/stores/sessionStore';
import { useQueueStore, DEFAULT_AUTOMATION, type QueueItem } from '@/stores/queueStore';
import type { Session } from '@/types';

const T0 = 1_800_000_000_000;
let mac: FakeMac;
let sid = '';
let nth = 0;

function Harness() {
  useGlobalQueueScheduler();
  return null;
}

function setQueue(items: Omit<QueueItem, 'sessionId'>[]): void {
  useQueueStore.setState({ queues: new Map(), automation: new Map() });
  if (items.length) mac.change(sid, items.map((it) => ({ ...it, sessionId: sid })));
}

/** Past the settle time, the first backoff and any jitter (a minute is more than all three). */
async function waitForResume(): Promise<void> {
  render(<Harness />);
  for (let t = 0; t < 60_000; t += 500) {
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  }
}

const resumed = () => mac.prompts.some((p) => p.sessionId === sid && p.text === DEFAULT_RESUME_PROMPT);

describe('auto-resume and the Lite build', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    mac = createFakeMac();
    vi.stubGlobal('fetch', mac.fetch);
    // One id a test: the store keeps what it knows of a session from one test to the next.
    sid = `lite-${++nth}`;
    const session = {
      sessionId: sid, title: 'Work', status: 'waiting', terminalId: 'term-1', lastActivityAt: T0,
      subagentCount: 0, userCancelledAt: null,
      interruption: { kind: 'api_error', line: 'API Error: 529 Overloaded', detectedAt: T0 },
    } as unknown as Session;
    useSessionStore.setState({ sessions: new Map([[sid, session]]) } as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('Full rescues a session with an empty queue', async () => {
    edition.lite = false;
    setQueue([]);
    await waitForResume();
    expect(resumed()).toBe(true);
  });

  it('Lite rescues a session with an empty queue too', async () => {
    edition.lite = true;
    setQueue([]);
    await waitForResume();
    expect(resumed()).toBe(true);
  });

  it('Lite sends nothing once the switch in QUEUE is off', async () => {
    edition.lite = true;
    setQueue([]);
    useQueueStore.setState({ automation: new Map([[sid, { ...DEFAULT_AUTOMATION, autoResume: false }]]) });
    await waitForResume();
    expect(mac.prompts).toEqual([]);
    expect(mac.asked).toEqual([]);
  });

  it('Lite rescues a session with queued prompts', async () => {
    edition.lite = true;
    setQueue([{ id: 1, text: 'next', position: 0, createdAt: T0, type: 'once', nextFireAt: 0 }]);
    // Auto-send off so the prompt stays queued: with it on, the queue sends first and then is empty.
    useQueueStore.setState({ automation: new Map([[sid, { ...DEFAULT_AUTOMATION, autoSend: false }]]) });
    await waitForResume();
    expect(resumed()).toBe(true);
    expect(useQueueStore.getState().queues.get(sid)).toHaveLength(1);
  });
});
