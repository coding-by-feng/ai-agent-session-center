// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AgendaPanelButton from './AgendaPanelButton';
import { AGENDA_TOGGLE_EVENT } from '@/lib/agendaToggle';
import { useAgendaStore } from '@/stores/agendaStore';
import type { AgendaTask } from '@/types/agenda';

const task = (id: string, completed: boolean): AgendaTask => ({
  id, title: id, priority: 'medium', tags: [], completed, createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z',
});

describe('AgendaPanelButton', () => {
  beforeEach(() => {
    useAgendaStore.setState({ tasks: new Map([['a', task('a', false)], ['b', task('b', true)], ['c', task('c', false)]]) });
  });
  afterEach(() => cleanup());

  it('shows the open-task count the NavBar shows, and says it', () => {
    render(<AgendaPanelButton />);
    const button = screen.getByRole('button', { name: 'Agenda, 2 open tasks' });
    expect(button.textContent).toContain('2');
  });

  it('shows no count when every task is done', () => {
    useAgendaStore.setState({ tasks: new Map([['b', task('b', true)]]) });
    render(<AgendaPanelButton />);
    const button = screen.getByRole('button', { name: 'Agenda' });
    expect(button.textContent).toBe('');
  });

  it('opens AGENDA the way the shortcut does', () => {
    let toggles = 0;
    const onToggle = () => { toggles += 1; };
    document.addEventListener(AGENDA_TOGGLE_EVENT, onToggle);
    render(<AgendaPanelButton />);
    fireEvent.click(screen.getByRole('button', { name: /Agenda/ }));
    expect(toggles).toBe(1);
    document.removeEventListener(AGENDA_TOGGLE_EVENT, onToggle);
  });
});
