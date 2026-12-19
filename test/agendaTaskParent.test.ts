// A task under another task, any depth (Dec 19 2026): what a move writes, the checks, delete, the column, the cloud.
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Database } from 'better-sqlite3';
import { addAgendaParentColumn, agendaParentProblem, applyAgendaUpdate, reparentedChildren } from '../server/agendaTaskChanges.js';
import type { AgendaTask } from '../src/types/agenda.js';
import { bodyToTask, taskToBody } from '../src/types/agendaSync.js';

const NOW = '2026-12-19T00:00:00.000Z';
const task = (id: string, parentId?: string): AgendaTask => ({
  id, title: id, priority: 'medium', tags: [], completed: false, createdAt: 'c', updatedAt: 'u', ...(parentId ? { parentId } : {}),
});
const all = [task('a'), task('b', 'a'), task('c', 'b'), task('d')];

describe('moving a task under another', () => {
  it('sets the parent; moving is not an edit; null brings it to the top; leaving it out keeps it', () => {
    const moved = applyAgendaUpdate(task('d'), { parentId: 'a' }, NOW);
    expect(moved).toMatchObject({ parentId: 'a', updatedAt: 'u' });
    expect(applyAgendaUpdate(moved, { title: 'x' }, NOW).parentId).toBe('a');
    expect(applyAgendaUpdate(moved, { parentId: null }, NOW)).not.toHaveProperty('parentId');
  });

  it('refuses a missing parent, itself and its own descendants at any depth', () => {
    expect(agendaParentProblem(all, 'd', 'nope')).toMatch(/no task/);
    expect(agendaParentProblem(all, 'a', 'a')).toMatch(/itself/);
    expect(agendaParentProblem(all, 'a', 'c')).toMatch(/subtasks/);
    expect(agendaParentProblem(all, 'c', 'd')).toBeNull();
    expect(agendaParentProblem(all, undefined, 'c')).toBeNull();
    expect(agendaParentProblem(all, 'a', null)).toBeNull();
  });

  it('deleting a task moves its children up to its own parent, or to the top', () => {
    expect(reparentedChildren(all, all[1]).map((t) => [t.id, t.parentId])).toEqual([['c', 'a']]);
    expect(reparentedChildren(all, all[0]).map((t) => [t.id, t.parentId])).toEqual([['b', undefined]]);
    expect(reparentedChildren(all, all[0])[0]).not.toHaveProperty('parentId');
  });
});

describe('the stored parent', () => {
  it('the column is added to an old database once, keeping its rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE agenda_tasks (id TEXT); INSERT INTO agenda_tasks VALUES ('a')");
    addAgendaParentColumn(db as unknown as Database);
    addAgendaParentColumn(db as unknown as Database);
    expect(db.prepare('SELECT * FROM agenda_tasks').all().map((r) => ({ ...r }))).toEqual([{ id: 'a', parent_id: null }]);
  });

  it('never goes to the cloud, and a pull keeps this Mac\'s parent', () => {
    const local = { ...task('b', 'a'), createdAt: NOW, updatedAt: NOW };
    const body = taskToBody(local);
    expect(body).not.toHaveProperty('parentId');
    expect(bodyToTask('b', { ...body, title: 'Renamed' }, undefined, undefined, undefined, local.parentId)).toMatchObject({ title: 'Renamed', parentId: 'a' });
  });
});
