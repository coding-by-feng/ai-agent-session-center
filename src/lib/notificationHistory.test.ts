// notificationHistory.test.ts — how the notifications center reads (Dec 21 2026): History's end labels and days, and
// the bell's groups, remote items and hides from the Mac's record.
import { describe, expect, it } from 'vitest';
import type { NotificationRecord } from '@/types/notification';
import { appendPage, dayLabel, endLabel, groupByDay } from './notificationHistory';
import { dismissedKeys, groupItems, recordKeyOf, remoteWaitItems, type WaitItem } from './attentionInbox';
import { isTurnFinish, remoteWaitSession, waitKindOf } from './waitKind';

const rec = (over: Partial<NotificationRecord> & { id: string }): NotificationRecord => ({
  key: 'local|s:question', kind: 'question', sessionId: 's', computerId: null, computer: null, title: 't', detail: 'd',
  raisedAt: 0, endedAt: null, end: null, endedBy: null, dismissedAt: null, dismissedBy: null, alertId: null, ...over,
});

const item = (over: Partial<WaitItem> & { key: string }): WaitItem => ({
  kind: 'question', sessionId: 's', title: 't', detail: 'd', since: 0, level: 'normal', ...over,
});

describe('endLabel', () => {
  it('says how it ended, by whom and after how long', () => {
    expect(endLabel(rec({ id: '1', endedAt: 120_000, end: 'answered', endedBy: 'Pixel 9' }))).toBe('answered on Pixel 9 after 2m');
    expect(endLabel(rec({ id: '2', endedAt: 30_000, end: 'cleared' }))).toBe('moved on after now');
    expect(endLabel(rec({ id: '3', endedAt: 5, end: 'dismissed', endedBy: null, dismissedBy: null }))).toBe('dismissed after now');
    expect(endLabel(rec({ id: '4', kind: 'finished', endedAt: 0, end: 'finished' }))).toBe('');
    expect(endLabel(rec({ id: '5', endedAt: 3_600_000, end: 'expired' }))).toBe('expired after 1h');
    expect(endLabel(rec({ id: '6' }))).toBe('still waiting');
  });

  it('keeps who hid a wait that ended later', () => {
    expect(endLabel(rec({ id: '1', endedAt: 60_000, end: 'cleared', dismissedAt: 1, dismissedBy: 'This Mac' })))
      .toBe('moved on after 1m · hidden on This Mac');
  });
});

describe('History by day', () => {
  const noon = new Date(2026, 11, 21, 12, 0).getTime();
  const day = 86_400_000;

  it('names today and yesterday, and a date before that', () => {
    expect(dayLabel(noon - 60_000, noon)).toBe('Today');
    expect(dayLabel(noon - day, noon)).toBe('Yesterday');
    expect(dayLabel(noon - 3 * day, noon)).not.toMatch(/Today|Yesterday/);
  });

  it('groups newest-first records into runs of one day', () => {
    const days = groupByDay([
      rec({ id: 'a', endedAt: noon }), rec({ id: 'b', endedAt: noon - 1000 }), rec({ id: 'c', endedAt: noon - day }),
    ], noon);
    expect(days.map((d) => [d.label, d.records.map((r) => r.id)])).toEqual([['Today', ['a', 'b']], ['Yesterday', ['c']]]);
  });

  it('adds a page without repeating a record already shown', () => {
    expect(appendPage([rec({ id: 'a' })], [rec({ id: 'a' }), rec({ id: 'b' })]).map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('the bell from the Mac’s record', () => {
  it('groups items as Questions, Approvals, Proceed asks, Alerts, skipping empty groups', () => {
    const groups = groupItems([
      item({ key: 'x', kind: 'alert' }), item({ key: 'y', kind: 'question' }), item({ key: 'z', kind: 'alert' }),
    ]);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.key)])).toEqual([['Questions', ['y']], ['Alerts', ['x', 'z']]]);
  });

  it("turns a paired computer's open waits into items, never this Mac's or a finished turn", () => {
    const items = remoteWaitItems([
      rec({ id: '1', computerId: 'pc1', computer: 'Air', sessionId: 'r1', kind: 'approval', raisedAt: 9 }),
      rec({ id: '2' }),
      rec({ id: '3', computerId: 'pc1', kind: 'finished' }),
    ]);
    expect(items).toEqual([expect.objectContaining({ key: 'pc1|r1:approval', computerId: 'pc1', computer: 'Air', since: 9, kind: 'approval' })]);
  });

  it('hides what any device dismissed, by the key the bell lists it under', () => {
    const keys = dismissedKeys([
      rec({ id: '1', dismissedAt: 1 }),
      rec({ id: '2', kind: 'alert', alertId: 'a9', dismissedAt: 1 }),
      rec({ id: '3', sessionId: 'open' }),
    ]);
    expect([...keys].sort()).toEqual(['alert:a9', 's:question']);
  });

  it("names each item's record on the Mac", () => {
    expect(recordKeyOf(item({ key: 's:question' }))).toBe('local|s:question');
    expect(recordKeyOf(item({ key: 'pc|s:question', computerId: 'pc' }))).toBe('pc|s:question');
    expect(recordKeyOf(item({ key: 'alert:a1', kind: 'alert', alertId: 'a1' }))).toBe('alert:a1');
  });
});

describe('waitKind', () => {
  it("reads a paired computer's row by the same rule", () => {
    expect(waitKindOf(remoteWaitSession({ status: 'approval', proceed: false, request: { kind: 'question', tool: 'Ask' } }))).toBe('question');
    expect(waitKindOf(remoteWaitSession({ status: 'approval', proceed: false, request: null }))).toBe('approval');
    expect(waitKindOf(remoteWaitSession({ status: 'idle', proceed: true, request: null }))).toBe('proceed');
    expect(waitKindOf(remoteWaitSession({ status: 'working', proceed: true, request: null }))).toBeNull();
  });

  it('counts a turn as finished only from busy to waiting', () => {
    expect(isTurnFinish('working', 'waiting')).toBe(true);
    expect(isTurnFinish('prompting', 'waiting')).toBe(true);
    expect(isTurnFinish('approval', 'waiting')).toBe(false);
    expect(isTurnFinish(undefined, 'waiting')).toBe(false);
  });
});
