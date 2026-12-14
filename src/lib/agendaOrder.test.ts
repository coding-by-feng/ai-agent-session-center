// The order a person drags agenda cards into (Dec 8 2026): one number on the moved card, between its new neighbours.
import { describe, it, expect } from 'vitest';
import type { AgendaTask } from '@/types';
import { agendaOrderKey, orderForMove, sortByAgendaOrder } from './agendaOrder';
import { sortTasks } from './agendaTasks';
import { inProgressLabel } from './agendaBoard';

const t = (id: string, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id, title: id, priority: 'medium', tags: [], completed: false, createdAt: `2026-12-0${id.charCodeAt(0) - 96}T00:00:00Z`, updatedAt: 'u', ...over,
});

describe('agendaOrderKey', () => {
  it('a dragged place wins; else FOCUS goes oldest-focused first and the list newest first', () => {
    expect(agendaOrderKey(t('a', { order: 5 }), 'list')).toBe(5);
    const [a, b] = [t('a', { focusedAt: '2026-12-08T01:00:00Z' }), t('b', { focusedAt: '2026-12-08T00:00:00Z' })];
    expect(sortByAgendaOrder([a, b], 'focus').map((x) => x.id)).toEqual(['b', 'a']);
    expect(sortTasks([t('a'), t('b'), t('c')], 'manual').map((x) => x.id)).toEqual(['c', 'b', 'a']);
  });
});

describe('orderForMove', () => {
  const shown = [t('a', { order: 10 }), t('b', { order: 20 }), t('c', { order: 30 })];
  it('lands halfway between the new neighbours, and that sorts it there', () => {
    const order = orderForMove(shown, 'c', 1, 'list');
    expect(order).toBe(15);
    const next = shown.map((x) => (x.id === 'c' ? { ...x, order: order ?? undefined } : x));
    expect(sortByAgendaOrder(next, 'list').map((x) => x.id)).toEqual(['a', 'c', 'b']);
  });
  it('one step past the edge at either end', () => {
    expect(orderForMove(shown, 'b', 0, 'list')).toBe(10 - 1000);
    expect(orderForMove(shown, 'a', 2, 'list')).toBe(30 + 1000);
  });
  it('null when it would not move or the card is not in the list', () => {
    expect(orderForMove(shown, 'b', 1, 'list')).toBeNull();
    expect(orderForMove(shown, 'x', 0, 'list')).toBeNull();
    expect(orderForMove([t('a')], 'a', 0, 'list')).toBeNull();
  });
  it('works between never-dragged cards, from their fallback keys', () => {
    const fresh = [t('c'), t('b'), t('a')]; // Manual: newest first
    const order = orderForMove(fresh, 'a', 0, 'list');
    expect(sortByAgendaOrder(fresh.map((x) => (x.id === 'a' ? { ...x, order: order ?? undefined } : x)), 'list').map((x) => x.id)).toEqual(['a', 'c', 'b']);
  });
});

describe('inProgressLabel', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  it('minutes, then hours, then days', () => {
    expect(inProgressLabel('2026-12-08T11:59:40Z', now)).toBe('In progress');
    expect(inProgressLabel('2026-12-08T11:48:00Z', now)).toBe('In progress · 12m');
    expect(inProgressLabel('2026-12-08T09:30:00Z', now)).toBe('In progress · 2h 30m');
    expect(inProgressLabel('2026-12-05T12:00:00Z', now)).toBe('In progress · 3 d');
  });
});
