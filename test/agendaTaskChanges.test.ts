// What a write to one agenda task changes: Focus, completion and "last changed".
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Database } from 'better-sqlite3';
import { applyAgendaUpdate, applyAgendaToggle, addAgendaFocusColumn, addAgendaProgressColumns, addAgendaReviewColumns, addAgendaSuperfocusColumn, createHeldNotes, supersededSuperfocus } from '../server/agendaTaskChanges.js';
import { bodyToTask, taskToBody } from '../src/types/agendaSync.js';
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

// Dec 15 2026: Superfocus, one task at a time, always in Focus, kept on this Mac.
describe('Superfocus', () => {
  it('superfocusing stamps it and puts the task in Focus; again keeps the time', () => {
    const out = applyAgendaUpdate(base, { superfocused: true }, NOW);
    expect(out).toMatchObject({ superfocusedAt: NOW, focusedAt: NOW, updatedAt: 'u' });
    expect(applyAgendaUpdate({ ...out, superfocusedAt: 's' }, { superfocused: true }, 'later').superfocusedAt).toBe('s');
  });
  it('Back to Focus keeps Focus; leaving Focus or completing lets Superfocus go', () => {
    const s = { ...base, focusedAt: 'f', superfocusedAt: 's' };
    expect(applyAgendaUpdate(s, { superfocused: false }, NOW)).toMatchObject({ focusedAt: 'f' });
    expect(applyAgendaUpdate(s, { superfocused: false }, NOW)).not.toHaveProperty('superfocusedAt');
    expect(applyAgendaUpdate(s, { focused: false }, NOW)).not.toHaveProperty('superfocusedAt');
    expect(applyAgendaUpdate(s, { completed: true }, NOW)).not.toHaveProperty('superfocusedAt');
    expect(applyAgendaToggle(s, NOW)).not.toHaveProperty('superfocusedAt');
    expect(applyAgendaUpdate(s, { title: 'N' }, NOW).superfocusedAt).toBe('s');
  });
  it('a completed task is never superfocused', () =>
    expect(applyAgendaUpdate({ ...base, completed: true }, { superfocused: true }, NOW)).not.toHaveProperty('superfocusedAt'));
  it('the one that had it gives it up, staying in Focus', () => {
    const tasks = [{ ...base, id: 'x', focusedAt: 'f', superfocusedAt: 's' }, { ...base, id: 'y', focusedAt: 'f' }, { ...base, id: 'z', focusedAt: 'f', superfocusedAt: 'now' }];
    expect(supersededSuperfocus(tasks, 'z')).toEqual([{ ...base, id: 'x', focusedAt: 'f' }]);
  });
  it('a cloud pull keeps it while the task stays open and in Focus, and never sends it', () => {
    const local = { ...base, focusedAt: 'f', superfocusedAt: '2026-12-01T00:00:00.000Z', createdAt: NOW, updatedAt: NOW };
    expect(taskToBody(local)).not.toHaveProperty('superfocusedAt');
    const body = taskToBody({ ...local, focusedAt: NOW });
    expect(bodyToTask('a', body, { superfocusedAt: local.superfocusedAt }).superfocusedAt).toBe(local.superfocusedAt);
    expect(bodyToTask('a', { ...body, focusedAt: null }, { superfocusedAt: local.superfocusedAt })).not.toHaveProperty('superfocusedAt');
    expect(bodyToTask('a', { ...body, completed: true }, { superfocusedAt: local.superfocusedAt })).not.toHaveProperty('superfocusedAt');
  });
  it('the column is added once', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE agenda_tasks (id TEXT PRIMARY KEY)');
    addAgendaSuperfocusColumn(db as unknown as Database);
    addAgendaSuperfocusColumn(db as unknown as Database);
    expect((db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>).map((c) => c.name)).toEqual(['id', 'superfocused_at']);
  });
});

describe('Reviewing and the line about a step (Dec 29 2026)', () => {
  const working = { ...base, startedAt: 's' };
  const review = { ...working, reviewAt: 'r', statusNote: 'Look at the board' };
  it('hands a task over once, starting one that was not started, without making it look edited', () => {
    expect(applyAgendaUpdate(base, { reviewing: true }, NOW)).toMatchObject({ startedAt: NOW, reviewAt: NOW, updatedAt: 'u' });
    expect(applyAgendaUpdate(review, { reviewing: true }, NOW)).toMatchObject({ startedAt: 's', reviewAt: 'r' });
  });
  it('taking it up again, stopping, completing or reopening ends Reviewing', () => {
    for (const change of [{ started: true }, { reviewing: false }, { started: false }, { completed: true }]) {
      expect(applyAgendaUpdate(review, change, NOW)).not.toHaveProperty('reviewAt');
    }
    expect(applyAgendaUpdate(review, { started: true }, NOW).startedAt).toBe('s');
    expect(applyAgendaUpdate(review, { reviewing: false }, NOW).startedAt).toBe('s');
    expect(applyAgendaToggle(review, NOW)).not.toHaveProperty('reviewAt');
    expect(applyAgendaToggle(review, NOW)).not.toHaveProperty('statusNote');
  });
  it('an ordinary edit keeps both', () => {
    expect(applyAgendaUpdate(review, { title: 'N' }, NOW)).toMatchObject({ reviewAt: 'r', statusNote: 'Look at the board' });
  });
  it('the line goes with its column, and can be set, replaced and cleared', () => {
    expect(applyAgendaUpdate(review, { started: true }, NOW)).not.toHaveProperty('statusNote');
    expect(applyAgendaUpdate(working, { statusNote: '  Which plan?  ' }, NOW).statusNote).toBe('Which plan?');
    expect(applyAgendaUpdate(working, { reviewing: true, statusNote: 'Check it' }, NOW).statusNote).toBe('Check it');
    expect(applyAgendaUpdate(review, { statusNote: null }, NOW)).not.toHaveProperty('statusNote');
    expect(applyAgendaUpdate(review, { statusNote: '  ' }, NOW)).not.toHaveProperty('statusNote');
    expect(applyAgendaUpdate(base, { statusNote: 'Not started' }, NOW)).not.toHaveProperty('statusNote');
  });
  it('stays on this Mac: never sent to the cloud, kept by a pull while the task is open and started', () => {
    const body = taskToBody(review);
    expect(body).not.toHaveProperty('reviewAt');
    expect(body).not.toHaveProperty('statusNote');
    expect(bodyToTask('a', body, review)).toMatchObject({ reviewAt: 'r', statusNote: 'Look at the board' });
    expect(bodyToTask('a', { ...body, startedAt: null }, review)).not.toHaveProperty('reviewAt');
    // Stopped and started again on another Mac.
    expect(bodyToTask('a', { ...body, startedAt: 'later' }, review)).not.toHaveProperty('reviewAt');
    expect(bodyToTask('a', { ...body, completed: true }, review)).not.toHaveProperty('statusNote');
  });
  it('a note keeps who wrote it, through an edit and a cloud pull, and a new note forgets the earlier writer', () => {
    const noted = applyAgendaUpdate(working, { statusNote: 'Which plan?', noteBy: 's1' }, NOW);
    expect(noted.noteBy).toBe('s1');
    expect(applyAgendaUpdate(noted, { title: 'N' }, NOW).noteBy).toBe('s1');
    expect(bodyToTask('a', taskToBody(noted), noted).noteBy).toBe('s1');
    expect(taskToBody(noted)).not.toHaveProperty('noteBy');
    expect(applyAgendaUpdate(noted, { statusNote: 'Mine' }, NOW)).not.toHaveProperty('noteBy');
    expect(applyAgendaUpdate(noted, { reviewing: true }, NOW)).not.toHaveProperty('noteBy');
  });
  it('holds the note a completion cleared, until the task is completed without one', () => {
    const held = createHeldNotes();
    const noted = { ...working, statusNote: 'Which plan?', noteBy: 's1' };
    held.remember(noted, applyAgendaToggle(noted, NOW));
    expect(held.of('a')).toEqual({ statusNote: 'Which plan?', noteBy: 's1' });
    held.remember(applyAgendaToggle(noted, NOW), applyAgendaToggle(noted, NOW)); // a repeated completion
    expect(held.of('a').statusNote).toBe('Which plan?');
    held.remember(working, applyAgendaToggle(working, NOW));
    expect(held.of('a')).toEqual({});
  });
  it('the two columns are added to an old database once, keeping its rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE agenda_tasks (id TEXT); INSERT INTO agenda_tasks VALUES ('a')");
    addAgendaReviewColumns(db as unknown as Database);
    addAgendaReviewColumns(db as unknown as Database);
    expect(db.prepare('SELECT * FROM agenda_tasks').all().map((r) => ({ ...r }))).toEqual([{ id: 'a', review_at: null, status_note: null, note_by: null }]);
  });
});
