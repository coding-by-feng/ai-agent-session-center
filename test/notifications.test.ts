// test/notifications.test.ts — the notifications center's record (server/notifications/, Dec 21 2026): the store
// (memory and SQLite), the tracker that opens and closes records, the routes cut per device, and the paired-computer
// watch. Fake sessions, a real alert store, an in-memory database: nothing here reaches a process or another computer.
import { createServer, type Server } from 'http';
import express, { type Request } from 'express';
import { DatabaseSync } from 'node:sqlite';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAlertStore, type AlertStore } from '../server/alerts/alertStore.js';
import {
  memoryNotificationStore, sqliteNotificationStore, NOTIFICATION_KEEP_DAYS, NOTIFICATION_KEEP_ROWS,
  type NotificationStore,
} from '../server/notifications/notificationStore.js';
import {
  ANSWER_WINDOW_MS, COMPUTER_STALE_MS, createNotificationTracker, waitKey,
  type NotificationTracker, type TrackedSession,
} from '../server/notifications/notificationTracker.js';
import { createNotificationsService, type NotificationsService } from '../server/notifications/notificationsRouter.js';
import { parseComputerRows, watchComputersOnce } from '../server/notifications/computerWatch.js';
import type { NotificationRecord, NotificationsUpdatePayload } from '../src/types/notification.js';
import { waitItemKeyOf } from '../src/types/notification.js';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

const DAY = 24 * 60 * 60 * 1000;

function record(over: Partial<NotificationRecord> & { id: string }): NotificationRecord {
  return {
    key: `local|s:${over.id}`, kind: 'question', sessionId: 's', computerId: null, computer: null, title: 't', detail: 'd',
    raisedAt: 1, endedAt: null, end: null, endedBy: null, dismissedAt: null, dismissedBy: null, alertId: null, ...over,
  };
}

describe.each([
  ['memory', () => memoryNotificationStore()],
  ['sqlite', () => sqliteNotificationStore(new DatabaseSync(':memory:') as unknown as Database.Database)],
])('notification store (%s)', (_name, make) => {
  let store: NotificationStore;
  beforeEach(() => { store = make(); });

  it('lists open rows newest first and ended rows by their end, with filters and paging', () => {
    store.insert(record({ id: 'a', raisedAt: 10 }));
    store.insert(record({ id: 'b', raisedAt: 20 }));
    store.insert(record({ id: 'c', raisedAt: 5, endedAt: 30, end: 'cleared', kind: 'approval' }));
    store.insert(record({ id: 'd', raisedAt: 6, endedAt: 40, end: 'finished', kind: 'finished', computerId: 'pc1', computer: 'Air' }));
    expect(store.open().map((r) => r.id)).toEqual(['b', 'a']);
    expect(store.history({ limit: 10 }).map((r) => r.id)).toEqual(['d', 'c']);
    expect(store.history({ limit: 10, before: { at: 40 } }).map((r) => r.id)).toEqual(['c']);
    expect(store.history({ limit: 10, kind: 'approval' }).map((r) => r.id)).toEqual(['c']);
    expect(store.history({ limit: 10, computerId: 'local' }).map((r) => r.id)).toEqual(['c']);
    expect(store.history({ limit: 10, computerId: 'pc1' }).map((r) => r.id)).toEqual(['d']);
    expect(store.history({ limit: 1 }).map((r) => r.id)).toEqual(['d']);
  });

  it('updates a row and reads it back whole', () => {
    store.insert(record({ id: 'a' }));
    const after = store.update('a', { endedAt: 9, end: 'answered', endedBy: 'Pixel' });
    expect(after).toMatchObject({ id: 'a', endedAt: 9, end: 'answered', endedBy: 'Pixel', title: 't' });
    expect(store.get('a')).toEqual(after);
    expect(store.update('missing', { endedAt: 1 })).toBeNull();
  });

  it('pages rows that ended in the same millisecond by id, so none is skipped', () => {
    for (const id of ['t1', 't2', 't3']) store.insert(record({ id, key: id, endedAt: 70, end: 'expired' }));
    const first = store.history({ limit: 2 });
    expect(first.map((r) => r.id)).toEqual(['t3', 't2']);
    const last = first.at(-1)!;
    expect(store.history({ limit: 2, before: { at: last.endedAt!, id: last.id } }).map((r) => r.id)).toEqual(['t1']);
  });

  it('prunes ended rows past the age and the row cap, never open ones', () => {
    const now = 100 * DAY;
    store.insert(record({ id: 'old', endedAt: now - (NOTIFICATION_KEEP_DAYS + 1) * DAY, end: 'cleared' }));
    store.insert(record({ id: 'openOld', raisedAt: 1 }));
    for (let i = 0; i < NOTIFICATION_KEEP_ROWS + 3; i++) store.insert(record({ id: `r${i}`, endedAt: now - i, end: 'cleared' }));
    store.prune(now);
    expect(store.get('old')).toBeNull();
    expect(store.get('openOld')).not.toBeNull();
    expect(store.get('r0')).not.toBeNull();
    expect(store.get(`r${NOTIFICATION_KEEP_ROWS + 2}`)).toBeNull();
    expect(store.history({ limit: 5000 }).length).toBeLessThanOrEqual(NOTIFICATION_KEEP_ROWS);
  });
});

describe('notification tracker', () => {
  let store: NotificationStore;
  let alerts: AlertStore;
  let sessions: Map<string, TrackedSession>;
  let clock: number;
  let changes: number;
  let tracker: NotificationTracker;
  let silent: Set<string>;

  beforeEach(() => {
    let n = 0;
    store = memoryNotificationStore();
    alerts = createAlertStore({ newId: () => `al${++n}` });
    sessions = new Map();
    silent = new Set();
    clock = 1_000_000;
    changes = 0;
    let id = 0;
    tracker = createNotificationTracker({
      store,
      getSession: (sid) => sessions.get(sid) ?? null,
      shouldRecord: (s) => !silent.has(s.sessionId),
      dismissAlert: (aid) => { alerts.dismiss(aid); },
      openAlertIds: () => new Set(alerts.list().map((a) => a.id)),
      onChange: () => { changes++; },
      now: () => clock,
      newId: () => `n${++id}`,
    });
    alerts.onChange((c) => tracker.observeAlert(c));
  });

  const see = (s: TrackedSession, replacesId?: string) => { sessions.set(s.sessionId, s); tracker.observeSession(s, replacesId); };

  it('opens a record for a wait once, and closes it as cleared when the session moves on', () => {
    see({ sessionId: 's1', status: 'approval', title: 'api', pendingTool: 'Bash' });
    see({ sessionId: 's1', status: 'approval', title: 'api', pendingTool: 'Bash' });
    expect(store.open()).toHaveLength(1);
    expect(store.open()[0]).toMatchObject({ kind: 'approval', detail: 'approve Bash', title: 'api', key: waitKey(null, 's1', 'approval') });
    clock += 5000;
    see({ sessionId: 's1', status: 'working', title: 'api' });
    expect(store.open()).toHaveLength(0);
    expect(store.history({ limit: 5 })[0]).toMatchObject({ end: 'cleared', endedBy: null, endedAt: clock });
  });

  it('records the answering device when an answer route cleared it, only within the window', () => {
    see({ sessionId: 's1', status: 'input', title: 'q' });
    tracker.noteAnswer('s1', 'Pixel 9');
    see({ sessionId: 's1', status: 'working', title: 'q' });
    expect(store.history({ limit: 5 })[0]).toMatchObject({ kind: 'question', end: 'answered', endedBy: 'Pixel 9' });

    see({ sessionId: 's2', status: 'input', title: 'q2' });
    tracker.noteAnswer('s2', 'Pixel 9');
    clock += ANSWER_WINDOW_MS + 1;
    see({ sessionId: 's2', status: 'working', title: 'q2' });
    expect(store.history({ limit: 1 })[0]).toMatchObject({ sessionId: 's2', end: 'cleared', endedBy: null });
  });

  it('keeps a finished turn open until it is seen, then History dates it by when it finished', () => {
    see({ sessionId: 's1', status: 'working', title: 'w' });
    clock += 10;
    see({ sessionId: 's1', status: 'waiting', title: 'w' });
    const finishedAt = clock;
    expect(store.open()).toEqual([expect.objectContaining({ kind: 'finished', key: waitKey(null, 's1', 'finished'), raisedAt: finishedAt })]);
    expect(store.history({ limit: 5 })).toHaveLength(0);
    see({ sessionId: 's1', status: 'idle', title: 'w' }); // the five-minute decay is not "seen"
    expect(store.open()).toHaveLength(1);
    clock += 60_000;
    expect(tracker.dismiss(waitKey(null, 's1', 'finished'), 'Pixel 9')).toMatchObject({ end: 'finished', endedAt: finishedAt, endedBy: 'Pixel 9', dismissedAt: null });
    expect(store.open()).toHaveLength(0);
  });

  it('closes a finished turn when its session works again, asks, ends or goes Silent, and keeps one per session', () => {
    const finish = (id: string) => { see({ sessionId: id, status: 'working' }); see({ sessionId: id, status: 'waiting' }); };
    for (const status of ['prompting', 'approval', 'ended']) {
      finish('s1');
      expect(store.open().map((r) => r.kind)).toEqual(['finished']);
      see({ sessionId: 's1', status });
      expect(store.open().filter((r) => r.kind === 'finished')).toHaveLength(0);
      see({ sessionId: 's1', status: 'idle' });
    }
    finish('s2');
    finish('s2');
    expect(store.open()).toHaveLength(1);
    silent.add('s2');
    see({ sessionId: 's2', status: 'waiting' });
    expect(store.open()).toHaveLength(0);
    expect(new Set(store.history({ limit: 20, kind: 'finished' }).map((r) => r.end))).toEqual(new Set(['finished']));
  });

  it('sweep closes the finished turn of a session that is gone or busy, never one still unseen', () => {
    for (const id of ['gone', 'busy', 'unseen']) { see({ sessionId: id, status: 'working' }); see({ sessionId: id, status: 'waiting' }); }
    sessions.delete('gone');
    sessions.set('busy', { sessionId: 'busy', status: 'working' });
    sessions.set('unseen', { sessionId: 'unseen', status: 'idle' });
    tracker.sweep();
    expect(store.open().map((r) => r.sessionId)).toEqual(['unseen']);
    expect(store.history({ limit: 5 }).map((r) => r.end)).toEqual(['finished', 'finished']);
  });

  it('carries a finished turn to the new id of a re-keyed session', () => {
    see({ sessionId: 'old', status: 'working' });
    see({ sessionId: 'old', status: 'waiting' });
    see({ sessionId: 'new', status: 'waiting' }, 'old');
    expect(store.open().map((r) => r.key)).toEqual([waitKey(null, 'new', 'finished')]);
  });

  it('skips a Silent session and a floating one', () => {

    silent.add('quiet');
    see({ sessionId: 'quiet', status: 'working' });
    see({ sessionId: 'quiet', status: 'approval', pendingTool: 'Bash' });
    see({ sessionId: 'quiet', status: 'waiting' });
    see({ sessionId: 'f', status: 'approval', isFloating: true });
    expect(store.open()).toHaveLength(0);
    expect(store.history({ limit: 10 })).toHaveLength(0);
  });

  it('moves open records to the new id when a session is re-keyed', () => {
    see({ sessionId: 'term-1', status: 'input' });
    see({ sessionId: 'claude-1', status: 'input' }, 'term-1');
    expect(store.open().map((r) => r.key)).toEqual([waitKey(null, 'claude-1', 'question')]);
  });

  it('dismiss hides a wait for every device but keeps it open until it ends', () => {
    see({ sessionId: 's1', status: 'input' });
    const rec = tracker.dismiss(waitKey(null, 's1', 'question'), 'This Mac');
    expect(rec).toMatchObject({ dismissedBy: 'This Mac', endedAt: null });
    see({ sessionId: 's1', status: 'working' });
    expect(store.history({ limit: 1 })[0]).toMatchObject({ end: 'cleared', dismissedBy: 'This Mac' });
    expect(tracker.dismiss('nope', 'x')).toBeNull();
  });

  it('follows a central alert: raised, raised again, dismissed by a device or by the central', () => {
    sessions.set('s1', { sessionId: 's1', status: 'idle', title: 'watchdog' });
    const r = alerts.raise({ centralId: 'c', centralSessionId: null, sessionId: 's1', key: 'disk', message: 'disk 92%' });
    if (!r.ok) throw new Error('raise failed');
    alerts.raise({ centralId: 'c', centralSessionId: null, sessionId: 's1', key: 'disk', message: 'disk 95%' });
    expect(store.open()).toHaveLength(1);
    expect(store.open()[0]).toMatchObject({ kind: 'alert', detail: 'disk 95%', alertId: r.alert.id, title: 'watchdog' });
    tracker.dismiss(`alert:${r.alert.id}`, 'Pixel 9');
    expect(alerts.list()).toHaveLength(0);
    expect(store.history({ limit: 1 })[0]).toMatchObject({ end: 'dismissed', endedBy: 'Pixel 9' });

    clock += 1000;
    const r2 = alerts.raise({ centralId: 'c', centralSessionId: null, sessionId: 's1', key: 'cpu', message: 'cpu' });
    if (!r2.ok) throw new Error('raise failed');
    clock += 1000;
    alerts.dismiss(r2.alert.id);
    expect(store.history({ limit: 1 })[0]).toMatchObject({ alertId: r2.alert.id, end: 'dismissed', endedBy: null });
  });

  it('moves a raised-again alert to its new session, so the per-device cut follows it', () => {
    sessions.set('a', { sessionId: 'a', status: 'idle', title: 'shared one' });
    sessions.set('b', { sessionId: 'b', status: 'idle', title: 'hidden one' });
    const r = alerts.raise({ centralId: 'c', centralSessionId: null, sessionId: 'a', key: 'k', message: 'one' });
    if (!r.ok) throw new Error('raise failed');
    alerts.raise({ centralId: 'c', centralSessionId: null, sessionId: 'b', key: 'k', message: 'two' });
    expect(store.open()[0]).toMatchObject({ sessionId: 'b', title: 'hidden one', detail: 'two' });
  });

  it('does not open an approval for a question answered remotely while the card still reads approval', () => {
    see({ sessionId: 's1', status: 'approval', title: 'q', pendingRequest: { kind: 'question' } } as TrackedSession);
    expect(store.open()[0]).toMatchObject({ kind: 'question' });
    tracker.noteAnswer('s1', 'Pixel 9');
    see({ sessionId: 's1', status: 'approval', title: 'q', pendingRequest: null } as TrackedSession);
    expect(store.open()).toHaveLength(0);
    expect(store.history({ limit: 5 }).map((r) => [r.kind, r.end, r.endedBy])).toEqual([['question', 'answered', 'Pixel 9']]);
  });

  it('sweep credits an answer it finds, and never carries it to the next wait', () => {
    see({ sessionId: 's1', status: 'input', title: 'q' });
    tracker.noteAnswer('s1', 'Pixel 9');
    sessions.set('s1', { sessionId: 's1', status: 'idle', title: 'q' });
    tracker.sweep();
    expect(store.history({ limit: 1 })[0]).toMatchObject({ end: 'answered', endedBy: 'Pixel 9' });
    clock += 1000;
    see({ sessionId: 's1', status: 'input', title: 'q' });
    see({ sessionId: 's1', status: 'working', title: 'q' });
    expect(store.history({ limit: 1 })[0]).toMatchObject({ end: 'cleared', endedBy: null });
  });

  it('a re-key onto an id that already has the moment open keeps one record per key', () => {
    see({ sessionId: 'new', status: 'input', title: 'q' });
    see({ sessionId: 'old', status: 'input', title: 'q' });
    sessions.delete('old');
    see({ sessionId: 'new', status: 'input', title: 'q' }, 'old');
    const open = store.open();
    expect(open).toHaveLength(1);
    expect(open[0].key).toBe(waitKey(null, 'new', 'question'));
  });

  it('sweep closes what no longer stands: a gone session, a quiet decay, an alert that expired', () => {
    see({ sessionId: 'gone', status: 'input' });
    see({ sessionId: 'decay', status: 'approval' });
    sessions.delete('gone');
    sessions.set('decay', { sessionId: 'decay', status: 'idle' });
    store.insert(record({ id: 'stale-alert', key: 'alert:zz', kind: 'alert', alertId: 'zz' }));
    tracker.sweep();
    const ends = Object.fromEntries(store.history({ limit: 10 }).map((r) => [r.sessionId === 's' ? 'alert' : r.sessionId, r.end]));
    expect(ends).toEqual({ gone: 'expired', decay: 'cleared', alert: 'expired' });
    expect(store.open()).toHaveLength(0);
  });

  it("tracks a paired computer's shared sessions, and expires them when it can't be read or is unpaired", () => {
    const air = { id: 'pc1', name: 'MacBook Air' };
    tracker.observeComputer(air, [
      { id: 'r1', title: 'etl', status: 'approval', proceed: false, request: { kind: 'question', tool: 'AskUserQuestion' } },
      { id: 'r2', title: 'web', status: 'working', proceed: false, request: null },
    ]);
    expect(store.open()).toEqual([expect.objectContaining({ kind: 'question', computerId: 'pc1', computer: 'MacBook Air', key: waitKey('pc1', 'r1', 'question') })]);
    tracker.observeComputer(air, [
      { id: 'r1', title: 'etl', status: 'waiting', proceed: true, request: null },
      { id: 'r2', title: 'web', status: 'waiting', proceed: false, request: null },
    ]);
    expect(store.open().map((r) => `${r.sessionId}:${r.kind}`).sort()).toEqual(['r1:proceed', 'r2:finished']);
    expect(store.history({ limit: 10 }).map((r) => r.kind)).toEqual(['question']);

    tracker.observeComputer(air, null);
    expect(store.open()).toHaveLength(2); // a missed read is not the end
    clock += COMPUTER_STALE_MS;
    tracker.observeComputer(air, null);
    expect(store.open()).toHaveLength(0);

    tracker.observeComputer(air, [{ id: 'r1', title: 'etl', status: 'input', proceed: false, request: null }]);
    tracker.keepComputers(new Set());
    expect(store.open()).toHaveLength(0);
    expect(store.history({ limit: 1 })[0].end).toBe('expired');
  });

  it('gives each live record the key the bell lists it under', () => {
    expect(waitItemKeyOf({ kind: 'question', sessionId: 's1', computerId: null, alertId: null })).toBe('s1:question');
    expect(waitItemKeyOf({ kind: 'question', sessionId: 's1', computerId: 'pc1', alertId: null })).toBe('pc1|s1:question');
    expect(waitItemKeyOf({ kind: 'alert', sessionId: 's1', computerId: null, alertId: 'a1' })).toBe('alert:a1');
  });
});

describe('notifications routes', () => {
  let store: NotificationStore;
  let tracker: NotificationTracker;
  let service: NotificationsService;
  let server: Server;
  let base = '';
  let published: Array<{ local: NotificationsUpdatePayload; remote: NotificationsUpdatePayload }>;
  let fullCopies: NotificationsUpdatePayload[] = [];
  const shared = new Set(['shared', 'archived-shared']);

  beforeEach(async () => {
    store = memoryNotificationStore();
    published = [];
    const sessions = new Map<string, TrackedSession>();
    tracker = createNotificationTracker({
      store,
      getSession: (id) => sessions.get(id) ?? null,
      shouldRecord: () => true,
      dismissAlert: () => undefined,
      openAlertIds: () => new Set(),
      onChange: () => service.republish(),
    });
    service = createNotificationsService({
      store,
      tracker,
      isLocal: (req: Request) => req.headers['x-test-remote'] !== '1',
      deviceOf: (req: Request) => (req.headers['x-test-remote'] === '1' ? 'Pixel 9' : 'This Mac'),
      remoteCanSee: (id, everything) => shared.has(id) || (everything && sessions.has(id)),
      isFull: (req: Request) => req.headers['x-test-full'] === '1',
      publish: (local, remote, full) => { published.push({ local, remote }); fullCopies.push(full); },
    });
    for (const id of ['shared', 'hidden']) {
      sessions.set(id, { sessionId: id, status: 'input', title: id });
      tracker.observeSession(sessions.get(id)!);
    }
    tracker.observeComputer({ id: 'pc1', name: 'Air' }, [{ id: 'r1', title: 'etl', status: 'input', proceed: false, request: null }]);
    store.insert(record({ id: 'h1', sessionId: 'archived-shared', endedAt: 50, end: 'cleared' }));
    store.insert(record({ id: 'h2', sessionId: 'hidden', endedAt: 60, end: 'cleared' }));
    const a = express();
    a.use(express.json());
    a.use('/api', service.router);
    server = createServer(a);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api`;
  });
  afterEach(() => {
    service.dispose();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const remote = { 'x-test-remote': '1' };
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  }

  it('lists every open record to this Mac and only shared, this-Mac ones to a remote device', async () => {
    const local = await call('GET', '/notifications');
    expect((local.body.open as NotificationRecord[]).map((r) => r.sessionId).sort()).toEqual(['hidden', 'r1', 'shared']);
    const phone = await call('GET', '/notifications', undefined, remote);
    expect((phone.body.open as NotificationRecord[]).map((r) => r.sessionId)).toEqual(['shared']);
  });

  // Dec 31 2026: a paired computer with Full control here sees unshared sessions, so their waits too; never another computer's.
  it('gives a computer with Full control every session of this Mac, and lets it dismiss them', async () => {
    const full = { ...remote, 'x-test-full': '1' };
    const seen = await call('GET', '/notifications', undefined, full);
    const open = seen.body.open as NotificationRecord[];
    expect(open.map((r) => r.sessionId).sort()).toEqual(['hidden', 'shared']);
    const history = await call('GET', '/notifications?state=history&limit=10', undefined, full);
    expect((history.body.records as NotificationRecord[]).map((r) => r.id)).toEqual(['h2', 'h1']);
    const key = open.find((r) => r.sessionId === 'hidden')!.key;
    expect((await call('POST', '/notifications/dismiss', { key }, remote)).status).toBe(404);
    expect((await call('POST', '/notifications/dismiss', { key }, full)).status).toBe(200);
    // Dismissed, it stays open (hidden in the bell) until the wait ends; the copy sent to that computer says so.
    await vi.waitFor(() => expect(fullCopies.at(-1)?.open.find((r) => r.sessionId === 'hidden')?.dismissedAt).toEqual(expect.any(Number)));
  });

  it('reads History cut the same way, and never a paired computer for a remote device', async () => {
    const local = await call('GET', '/notifications?state=history&limit=10');
    expect((local.body.records as NotificationRecord[]).map((r) => r.id)).toEqual(['h2', 'h1']);
    const phone = await call('GET', '/notifications?state=history&limit=10', undefined, remote);
    expect((phone.body.records as NotificationRecord[]).map((r) => r.id)).toEqual(['h1']);
    const phonePc = await call('GET', '/notifications?state=history&computer=pc1', undefined, remote);
    expect(phonePc.body.records).toEqual([]);
  });

  it('pages a remote History past hidden rows with a cursor, and says when there is more', async () => {
    for (let i = 0; i < 6; i++) store.insert(record({ id: `x${i}`, sessionId: 'hidden', endedAt: 100 + i, end: 'cleared' }));
    for (let i = 0; i < 3; i++) store.insert(record({ id: `y${i}`, sessionId: 'shared', endedAt: 10 + i, end: 'cleared' }));
    const p1 = await call('GET', '/notifications?state=history&limit=2', undefined, remote);
    // Eight rows read (limit × 4): six hidden, h2 hidden, then h1 shared.
    expect((p1.body.records as NotificationRecord[]).map((r) => r.id)).toEqual(['h1']);
    expect(p1.body.more).toBe(true);
    const ids: string[] = ['h1'];
    let next = p1.body.next as { at: number; id: string } | null;
    for (let guard = 0; next && guard < 10; guard++) {
      const page = await call('GET', `/notifications?state=history&limit=2&before=${next.at}&beforeId=${next.id}`, undefined, remote);
      ids.push(...(page.body.records as NotificationRecord[]).map((r) => r.id));
      next = page.body.more ? page.body.next as { at: number; id: string } : null;
    }
    expect(ids).toEqual(['h1', 'y2', 'y1', 'y0']);
  });

  it('dismisses for every device, by the device that asked, and 404s a record the caller may not see', async () => {
    const hiddenKey = waitKey(null, 'hidden', 'question');
    expect((await call('POST', '/notifications/dismiss', { key: hiddenKey }, remote)).status).toBe(404);
    expect((await call('POST', '/notifications/dismiss', { key: waitKey('pc1', 'r1', 'question') }, remote)).status).toBe(404);
    const ok = await call('POST', '/notifications/dismiss', { key: waitKey(null, 'shared', 'question') }, remote);
    expect(ok.status).toBe(200);
    expect(ok.body.record).toMatchObject({ dismissedBy: 'Pixel 9' });
    expect((await call('POST', '/notifications/dismiss', { nope: 1 })).status).toBe(400);
  });

  it('clears several at once, and leaves alone the ones the caller may not see', async () => {
    const keys = [waitKey(null, 'shared', 'question'), waitKey(null, 'hidden', 'question'), 'gone'];
    const phone = await call('POST', '/notifications/dismiss', { keys }, remote);
    expect(phone).toMatchObject({ status: 200, body: { ok: true, count: 1 } });
    expect(store.open().find((r) => r.sessionId === 'hidden')?.dismissedAt).toBeNull();
    expect((await call('POST', '/notifications/dismiss', { keys: [] })).status).toBe(400);
    expect((await call('POST', '/notifications/dismiss', { keys: Array.from({ length: 201 }, (_, i) => `k${i}`) })).status).toBe(400);
  });

  it('publishes each change cut per device, debounced', async () => {
    published = [];
    service.republish();
    service.republish();
    await new Promise((r) => setTimeout(r, 300));
    expect(published).toHaveLength(1);
    expect(published[0].local.open).toHaveLength(3);
    expect(published[0].remote.open.map((r) => r.sessionId)).toEqual(['shared']);
  });
});

describe('computer watch', () => {
  it('parses rows leniently and refuses a malformed answer', () => {
    expect(parseComputerRows({ sessions: [{ id: 'a', title: 't', status: 'input' }, { id: 5 }] })).toEqual([
      { id: 'a', title: 't', status: 'input', proceed: false, request: null },
    ]);
    expect(parseComputerRows('nope')).toBeNull();
  });

  it('reads each active computer once and drops computers no longer paired', async () => {
    const observed: Array<[string, unknown]> = [];
    const kept: string[][] = [];
    const tracker = {
      observeComputer: (c: { id: string }, rows: unknown) => observed.push([c.id, rows]),
      keepComputers: (ids: ReadonlySet<string>) => kept.push([...ids]),
    } as unknown as NotificationTracker;
    const get = vi.fn(async (_a: unknown, peer: { id: string }) => (peer.id === 'p1'
      ? { ok: true as const, data: { sessions: [{ id: 's', title: 't', status: 'input' }] } }
      : { ok: false as const, reason: 'offline' as const, message: 'x' }));
    const access = {
      list: () => [
        { id: 'p1', name: 'Air', status: 'active' }, { id: 'p2', name: 'Pro', status: 'active' }, { id: 'p3', name: 'New', status: 'pending' },
      ],
    };
    await watchComputersOnce({ tracker, access: () => access as never, get: get as never });
    expect(kept).toEqual([['p1', 'p2']]);
    expect(get).toHaveBeenCalledTimes(2);
    expect(observed).toEqual([['p1', [{ id: 's', title: 't', status: 'input', proceed: false, request: null }]], ['p2', null]]);

    await watchComputersOnce({ tracker, access: () => null, get: get as never });
    expect(kept.at(-1)).toEqual([]);
  });
});
