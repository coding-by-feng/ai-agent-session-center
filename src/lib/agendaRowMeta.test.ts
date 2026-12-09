// The phone Agenda row's second line (Dec 9 2026).
import { describe, expect, it } from 'vitest';
import { agendaRowMeta, shortTitle, taskLinks } from './agendaRowMeta';
import type { AgendaTask } from '@/types';

const now = new Date('2026-12-09T10:00:00');
const task = (over: Partial<AgendaTask> = {}): AgendaTask => ({
  id: 't', title: 'T', priority: 'urgent', tags: [], completed: false,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-08T00:00:00.000Z', ...over,
});
const text = (t: AgendaTask, groupBy?: 'priority' | 'due', outsideGroups = false) =>
  agendaRowMeta(t, { today: '2026-12-09', now, groupBy, outsideGroups }).map((p) => p.text);

describe('agendaRowMeta', () => {
  it('names the priority only where no heading does', () => {
    expect(text(task(), 'priority')).toEqual([]);
    expect(text(task(), 'due')).toEqual(['Urgent']);
    expect(text(task(), 'priority', true)).toEqual(['Urgent']);
  });

  it('in progress first, then due, tags, sessions, details, and the stale age last', () => {
    const t = task({
      startedAt: '2026-12-09T09:48:00', dueDate: '2026-12-01', tags: ['bank'], description: 'x',
      sessions: [{ sessionId: 's', title: 'Exmouth', linkedAt: '2026-12-01T00:00:00.000Z' }], updatedAt: '2026-05-01T00:00:00.000Z',
    });
    const parts = agendaRowMeta(t, { today: '2026-12-09', now, groupBy: 'priority' });
    expect(parts.map((p) => p.text)).toEqual(['In progress · 12m', 'Overdue · Dec 1', '#bank', '⌁ Exmouth', 'Details', '7 mo']);
    expect(parts.map((p) => p.tone)).toEqual(['progress', 'overdue', undefined, undefined, undefined, 'muted']);
  });

  it('a task due today says just Today, as the desktop card does', () => {
    expect(text(task({ dueDate: '2026-12-09' }), 'priority')).toEqual(['Today']);
  });

  it('a completed task shows neither in progress nor age', () => {
    expect(text(task({ completed: true, startedAt: '2026-12-09T09:00:00', updatedAt: '2026-01-01T00:00:00.000Z' }), 'priority')).toEqual([]);
  });
});

describe('links', () => {
  it('shortens addresses in a title, and lists each address once', () => {
    expect(shortTitle('see https://github.com/santifer/career-ops/blob/main/README.md now')).toBe('see github.com/…/README.md now');
    expect(taskLinks({ title: 'https://a.example/x', description: 'again https://a.example/x and https://b.example' }).map((l) => l.href))
      .toEqual(['https://a.example/x', 'https://b.example']);
  });
});
