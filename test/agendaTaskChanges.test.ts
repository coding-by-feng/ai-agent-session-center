// What a write to one agenda task changes: Focus, completion and "last changed".
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Database } from 'better-sqlite3';
import { applyAgendaUpdate, applyAgendaToggle, addAgendaFocusColumn, addAgendaProgressColumns } from '../server/agendaTaskChanges.js';
import type { AgendaTask } from '../src/types/agenda.js';

const NOW = '2026-12-01T00:00:00.000Z';
const base: AgendaTask = { id: 'a', title: 'T', priority: 'medium', tags: [], completed: false, createdAt: 'c', updatedAt: 'u' };

describe('applyAgendaUpdate', () => {
  it('focus stamps the time, and does not make a stale task look changed', () => {
    const out = applyAgendaUpdate(base, { focused: true }, NOW);
    expect(out).toMatchObject({ focusedAt: NOW, updatedAt: 'u' });
    expect(out).not.toHaveProperty('focused');
  });
  it('focusing again keeps its place', () =>
    expect(applyAgendaUpdate({ ...base, focusedAt: 'f' }, { focused: true }, NOW).focusedAt).toBe('f'));
  it('unfocus clears it; an edit keeps it', () => {
    const f = { ...base, focusedAt: 'f' };
    expect(applyAgendaUpdate(f, { focused: false }, NOW).focusedAt).toBeUndefined();
    expect(applyAgendaUpdate(f, { title: 'N' }, NOW)).toMatchObject({ focusedAt: 'f', title: 'N', updatedAt: NOW });
  });
  it('completing releases focus, and a completed task cannot be focused', () => {
    expect(applyAgendaUpdate({ ...base, focusedAt: 'f' }, { completed: true }, NOW)).toMatchObject({ focusedAt: undefined, completedAt: NOW });
    expect(applyAgendaUpdate({ ...base, completed: true }, { focused: true }, NOW).focusedAt).toBeUndefined();
  });
  it('undo of a completion restores both', () =>
    expect(applyAgendaUpdate({ ...base, completed: true, completedAt: 'x' }, { completed: false, focused: true }, NOW))
      .toMatchObject({ completed: false, completedAt: undefined, focusedAt: NOW }));
  it('a null date clears it', () =>
    expect(applyAgendaUpdate({ ...base, dueDate: 'd' }, { dueDate: null }, NOW).dueDate).toBeUndefined());
});

it('toggling releases focus both ways', () => {
  const done = applyAgendaToggle({ ...base, focusedAt: 'f' }, NOW);
  expect(done).toMatchObject({ completed: true, completedAt: NOW, focusedAt: undefined });
  expect(applyAgendaToggle(done, NOW)).toMatchObject({ completed: false, completedAt: undefined, focusedAt: undefined });
});

it('the column is added to an old database once, keeping its rows', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE agenda_tasks (id TEXT); INSERT INTO agenda_tasks VALUES ('a')");
  addAgendaFocusColumn(db as unknown as Database);
  addAgendaFocusColumn(db as unknown as Database);
  expect(db.prepare('SELECT * FROM agenda_tasks').all().map((r) => ({ ...r }))).toEqual([{ id: 'a', focused_at: null }]);
});

describe('In progress and the dragged place (Dec 8 2026)', () => {
  it('starting stamps the time once, does not make the task look changed, and stopping clears it', () => {
    const on = applyAgendaUpdate(base, { started: true }, NOW);
    expect(on).toMatchObject({ startedAt: NOW, updatedAt: 'u' });
    expect(applyAgendaUpdate({ ...base, startedAt: 's' }, { started: true }, NOW).startedAt).toBe('s');
    expect(applyAgendaUpdate(on, { started: false }, NOW)).not.toHaveProperty('startedAt');
  });
  it('completing ends In progress, and a completed task cannot start', () => {
    expect(applyAgendaUpdate({ ...base, startedAt: 's' }, { completed: true }, NOW)).not.toHaveProperty('startedAt');
    expect(applyAgendaUpdate({ ...base, completed: true }, { started: true }, NOW)).not.toHaveProperty('startedAt');
  });
  it('a place is kept by edits, forgotten by null, and dropped when the task enters or leaves Focus', () => {
    const placed = applyAgendaUpdate(base, { order: 2.5 }, NOW);
    expect(placed).toMatchObject({ order: 2.5, updatedAt: 'u' });
    expect(applyAgendaUpdate(placed, { title: 'N' }, NOW).order).toBe(2.5);
    expect(applyAgendaUpdate(placed, { order: null }, NOW)).not.toHaveProperty('order');
    expect(applyAgendaUpdate(placed, { focused: true }, NOW)).not.toHaveProperty('order');
    expect(applyAgendaUpdate({ ...placed, focusedAt: 'f' }, { focused: false }, NOW)).not.toHaveProperty('order');
    expect(applyAgendaUpdate({ ...placed, focusedAt: 'f' }, { focused: true }, NOW).order).toBe(2.5);
  });
  it('the two columns are added to an old database once, keeping its rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE agenda_tasks (id TEXT); INSERT INTO agenda_tasks VALUES ('a')");
    addAgendaProgressColumns(db as unknown as Database);
    addAgendaProgressColumns(db as unknown as Database);
    expect(db.prepare('SELECT * FROM agenda_tasks').all().map((r) => ({ ...r }))).toEqual([{ id: 'a', started_at: null, sort_order: null }]);
  });
});
