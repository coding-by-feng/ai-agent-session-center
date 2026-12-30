// stopFlashing.test.ts — ✓✓ (Dec 30 2026): what a press quiets, for how long, and what it leaves alone.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { stopFlashing } from './stopFlashing';
import { useAttentionStore } from '@/stores/attentionStore';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';
import type { NotificationRecord } from '@/types/notification';

const session = (sessionId: string, over: Partial<Session> = {}) => ({ sessionId, title: sessionId, status: 'waiting', ...over }) as Session;
const finish = (id: string) => ({ key: `local|${id}:finished`, kind: 'finished', sessionId: id, computerId: null, raisedAt: 1, endedAt: null, dismissedAt: null }) as unknown as NotificationRecord;
const put = (...list: Session[]) => useSessionStore.setState({ sessions: new Map(list.map((s) => [s.sessionId, s])) });
const stopped = () => [...useCardEffectStore.getState().stopped.keys()];
const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  useCardEffectStore.setState({ on: true, stopped: new Map(), robot: null, shaking: new Set() });
  useAttentionStore.setState({ records: [] });
});

describe('stopFlashing', () => {
  it('marks a finish seen on every device and leaves a wait in the bell', () => {
    const done = session('done');
    const asks = session('asks', { status: 'approval' });
    const proceed = session('proceed', { pendingProceedAt: 5 });
    put(done, asks, proceed);
    useAttentionStore.setState({ records: [finish('done'), finish('proceed'), finish('other')] });
    useCardEffectStore.setState({ robot: { sessionId: 'done', tone: 'finished', more: 0, shownAt: 0 }, shaking: new Set(['done']) });
    const onSeen = vi.fn();

    stopFlashing([done, asks, proceed], onSeen);

    expect(onSeen.mock.calls.map(([s]) => s.sessionId)).toEqual(['done']);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ keys: ['local|done:finished'] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useAttentionStore.getState().records.map((r) => r.sessionId)).toEqual(['proceed', 'other']);
    expect(stopped()).toEqual(['done', 'asks', 'proceed']);
    expect(useCardEffectStore.getState()).toMatchObject({ robot: null, shaking: new Set() });
  });

  it('forgets a moment once it is over, though no list is on screen', () => {
    const asks = session('asks', { status: 'approval' });
    put(asks);
    stopFlashing([asks], vi.fn());
    put({ ...asks, status: 'working' });
    expect(stopped()).toEqual([]);
    // And it watches again after the next press.
    put(asks);
    stopFlashing([asks], vi.fn());
    put({ ...asks, title: 'renamed' });
    expect(stopped()).toEqual(['asks']);
    put();
    expect(stopped()).toEqual([]);
  });

  it('glows again when the card is fired again: a new moment or an Urgent reminder', () => {
    const asks = session('asks', { status: 'approval' });
    const other = session('other', { status: 'approval' });
    put(asks, other);
    stopFlashing([asks, other], vi.fn());
    useCardEffectStore.getState().fire([{ sessionId: 'asks', tone: 'needs', effect: 'shake' }], 1);
    expect(stopped()).toEqual(['other']);
  });
});
