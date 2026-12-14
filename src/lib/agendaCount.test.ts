import { describe, it, expect } from 'vitest';
import type { AgendaTask } from '@/types/agenda';
import { agendaButtonLabel, countOpenTasks, openTaskBadge } from './agendaCount';

const task = (id: string, completed: boolean): AgendaTask => ({
  id, title: id, priority: 'medium', tags: [], completed, createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z',
});

describe('agendaCount', () => {
  it('counts only open tasks', () => {
    expect(countOpenTasks([task('a', false), task('b', true), task('c', false)])).toBe(2);
    expect(countOpenTasks([])).toBe(0);
  });

  it('caps the badge at 99+', () => {
    expect(openTaskBadge(7)).toBe('7');
    expect(openTaskBadge(99)).toBe('99');
    expect(openTaskBadge(100)).toBe('99+');
  });

  it('names the button with the count, singular and plural', () => {
    expect(agendaButtonLabel(0)).toBe('Agenda');
    expect(agendaButtonLabel(1)).toBe('Agenda, 1 open task');
    expect(agendaButtonLabel(3)).toBe('Agenda, 3 open tasks');
  });
});
