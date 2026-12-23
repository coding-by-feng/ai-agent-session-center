// @vitest-environment jsdom
// firstRunGuideStore.test.ts — the guide's saved progress, and the tracking
// that ticks a step when the user actually does it, any way they do it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Session } from '@/types';

const KEY = 'first-run-guide';

type Stores = {
  guide: typeof import('./firstRunGuideStore');
  session: typeof import('./sessionStore');
  room: typeof import('./roomStore');
  queue: typeof import('./queueStore');
};

/** Fresh store modules, reading whatever localStorage holds now. */
async function load(): Promise<Stores> {
  vi.resetModules();
  return {
    guide: await import('./firstRunGuideStore'),
    session: await import('./sessionStore'),
    room: await import('./roomStore'),
    queue: await import('./queueStore'),
  };
}

const session = (id: string, over: Partial<Session> = {}) =>
  ({ sessionId: id, status: 'idle', title: id, ...over }) as Session;

const saved = () => JSON.parse(localStorage.getItem(KEY) ?? 'null');

beforeEach(() => {
  localStorage.clear();
});

describe('who gets the guide', () => {
  it('a device that has never used AASC gets it, and that is saved at once', async () => {
    const { guide } = await load();
    expect(guide.useFirstRunGuideStore.getState().closed).toBe(false);
    expect(saved()).toEqual({ v: 1, closed: false, done: [] });
  });

  it('a device that already retired the LIVE tip does not', async () => {
    localStorage.setItem('live-hint-dismissed', '1');
    const { guide } = await load();
    expect(guide.useFirstRunGuideStore.getState().closed).toBe(true);
    expect(saved()).toEqual({ v: 1, closed: true, done: [] });
  });

  it('a device that already has rooms does not', async () => {
    localStorage.setItem('session-rooms', JSON.stringify([{ id: 'r1', name: 'Work', sessionIds: [], roomIndex: 0 }]));
    const { guide } = await load();
    expect(guide.useFirstRunGuideStore.getState().closed).toBe(true);
  });

  it('a started guide survives the LIVE tip being retired later (a card click retires both)', async () => {
    localStorage.setItem(KEY, JSON.stringify({ v: 1, closed: false, done: ['start'] }));
    localStorage.setItem('live-hint-dismissed', '1');
    const { guide } = await load();
    expect(guide.useFirstRunGuideStore.getState().closed).toBe(false);
    expect([...guide.useFirstRunGuideStore.getState().done]).toEqual(['start']);
  });
});

describe('progress', () => {
  it('ticks a step once and saves it', async () => {
    const { guide } = await load();
    const { markDone } = guide.useFirstRunGuideStore.getState();
    markDone('room');
    markDone('room');
    expect([...guide.useFirstRunGuideStore.getState().done]).toEqual(['room']);
    expect(saved()).toEqual({ v: 1, closed: false, done: ['room'] });
  });

  // Dec 23 2026: suites ship now, so the Full guide's Skills step must be done too.
  it('closes itself for good once every step is done, Skills included', async () => {
    const { guide } = await load();
    const { markDone } = guide.useFirstRunGuideStore.getState();
    for (const id of ['start', 'open', 'queue', 'room', 'tabs'] as const) markDone(id);
    expect(guide.useFirstRunGuideStore.getState().closed).toBe(false);
    markDone('skills');
    expect(guide.useFirstRunGuideStore.getState().closed).toBe(true);
    expect(saved().closed).toBe(true);
  });

  it('✕ closes it for good; a closed guide records nothing', async () => {
    const { guide } = await load();
    guide.useFirstRunGuideStore.getState().dismiss();
    guide.useFirstRunGuideStore.getState().markDone('open');
    expect(guide.useFirstRunGuideStore.getState().closed).toBe(true);
    expect(saved()).toEqual({ v: 1, closed: true, done: [] });
  });

  it('reopening starts the steps over', async () => {
    const { guide } = await load();
    guide.useFirstRunGuideStore.getState().markDone('open');
    guide.useFirstRunGuideStore.getState().dismiss();
    guide.useFirstRunGuideStore.getState().reopen();
    expect(guide.useFirstRunGuideStore.getState().closed).toBe(false);
    expect(guide.useFirstRunGuideStore.getState().done.size).toBe(0);
    expect(saved()).toEqual({ v: 1, closed: false, done: [] });
  });

  it('keeps working for this visit when storage refuses to save', async () => {
    const { guide } = await load();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    guide.useFirstRunGuideStore.getState().markDone('open');
    expect(guide.useFirstRunGuideStore.getState().done.has('open')).toBe(true);
    setItem.mockRestore();
  });
});

describe('trackGuideProgress — ticks what the user really did', () => {
  let stop: () => void = () => {};
  afterEach(() => stop());

  it('a listed session ticks Start; an ended or floating one does not', async () => {
    const s = await load();
    stop = s.guide.trackGuideProgress();
    s.session.useSessionStore.setState({ sessions: new Map([['a', session('a', { status: 'ended' })], ['f', session('f', { isFloating: true })]]) });
    expect(s.guide.useFirstRunGuideStore.getState().done.has('start')).toBe(false);
    s.session.useSessionStore.setState({ sessions: new Map([['b', session('b')]]) });
    expect(s.guide.useFirstRunGuideStore.getState().done.has('start')).toBe(true);
  });

  it('an opened session ticks Open, and it stays ticked after the panel closes', async () => {
    const s = await load();
    stop = s.guide.trackGuideProgress();
    s.session.useSessionStore.setState({ selectedSessionId: 'b' });
    s.session.useSessionStore.setState({ selectedSessionId: null });
    expect(s.guide.useFirstRunGuideStore.getState().done.has('open')).toBe(true);
  });

  it('a room ticks Room; a queued prompt ticks Queue', async () => {
    const s = await load();
    stop = s.guide.trackGuideProgress();
    s.room.useRoomStore.setState({ rooms: [{ id: 'r1', name: 'Work', sessionIds: [], roomIndex: 0 }] as never });
    s.queue.useQueueStore.setState({ queues: new Map([['b', []]]) });
    expect(s.guide.useFirstRunGuideStore.getState().done.has('queue')).toBe(false);
    s.queue.useQueueStore.setState({
      queues: new Map([['b', [{ id: 1, sessionId: 'b', text: 'next', position: 0, createdAt: 1 }]]]),
    });
    const done = s.guide.useFirstRunGuideStore.getState().done;
    expect(done.has('room')).toBe(true);
    expect(done.has('queue')).toBe(true);
  });

  it('counts what is already true when it starts', async () => {
    const s = await load();
    s.session.useSessionStore.setState({ sessions: new Map([['b', session('b')]]) });
    stop = s.guide.trackGuideProgress();
    expect(s.guide.useFirstRunGuideStore.getState().done.has('start')).toBe(true);
  });

  it('records nothing once the guide is closed, and stops when told to', async () => {
    const s = await load();
    stop = s.guide.trackGuideProgress();
    s.guide.useFirstRunGuideStore.getState().dismiss();
    s.session.useSessionStore.setState({ selectedSessionId: 'b' });
    expect(s.guide.useFirstRunGuideStore.getState().done.size).toBe(0);
    stop();
    s.session.useSessionStore.setState({ selectedSessionId: null });
    s.guide.useFirstRunGuideStore.getState().reopen();
    s.session.useSessionStore.setState({ selectedSessionId: 'c' });
    expect(s.guide.useFirstRunGuideStore.getState().done.has('open')).toBe(false);
  });
});
