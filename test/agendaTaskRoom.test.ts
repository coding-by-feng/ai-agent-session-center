// A task's room (Dec 18 2026): what a room change writes, and the stored column.
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Database } from 'better-sqlite3';
import { agendaForClient, applyAgendaUpdate, addAgendaRoomColumn, parseAgendaRoom } from '../server/agendaTaskChanges.js';
import type { AgendaTask } from '../src/types/agenda.js';
import { bodyToTask, taskToBody } from '../src/types/agendaSync.js';

const NOW = '2026-12-18T00:00:00.000Z';
const base: AgendaTask = { id: 'a', title: 'T', priority: 'medium', tags: [], completed: false, createdAt: 'c', updatedAt: 'u' };
const dep = { id: 'dep', name: 'Deploy', ancestors: [{ id: 'ex', name: 'Exmouth' }] };

describe('filing a task under a room', () => {
  it('sets the room; filing is not an edit of the task', () => {
    expect(applyAgendaUpdate(base, { room: dep }, NOW)).toMatchObject({ room: dep, updatedAt: 'u' });
  });

  it('null clears it back to Ungrouped; leaving it out keeps it', () => {
    const filed = applyAgendaUpdate(base, { room: dep }, NOW);
    expect(applyAgendaUpdate(filed, { room: null }, NOW)).not.toHaveProperty('room');
    expect(applyAgendaUpdate(filed, { title: 'N' }, NOW).room).toEqual(dep);
  });
});

describe('the stored room', () => {
  it('reads back, and anything malformed reads as none', () => {
    expect(parseAgendaRoom(JSON.stringify(dep))).toEqual(dep);
    expect(parseAgendaRoom('{"id":"ex","name":"Exmouth"}')).toEqual({ id: 'ex', name: 'Exmouth' });
    for (const bad of [null, '', 'nope', '[]', '{"id":1}', '{"id":"x"}', '{"id":"x","name":"n","ancestors":[1]}']) {
      expect(parseAgendaRoom(bad)).toBeUndefined();
    }
  });

  it('the column is added to an old database once, keeping its rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE agenda_tasks (id TEXT); INSERT INTO agenda_tasks VALUES ('a')");
    addAgendaRoomColumn(db as unknown as Database);
    addAgendaRoomColumn(db as unknown as Database);
    expect(db.prepare('SELECT * FROM agenda_tasks').all().map((r) => ({ ...r }))).toEqual([{ id: 'a', room: null }]);
  });
});

describe('cloud agenda sync and the room', () => {
  it('the room never goes to the cloud, and a pull keeps this Mac\'s room', () => {
    const local: AgendaTask = { ...base, room: dep, createdAt: NOW, updatedAt: NOW };
    const body = taskToBody(local);
    expect(body).not.toHaveProperty('room');
    expect(bodyToTask('a', { ...body, title: 'Renamed elsewhere' }, undefined, undefined, local.room)).toMatchObject({ title: 'Renamed elsewhere', room: dep });
    expect(bodyToTask('a', body, undefined, undefined, undefined)).not.toHaveProperty('room');
  });
});

describe('what a remote device reads of a task\'s room', () => {
  const shownTo = (ids: string[]) => (id: string) => ids.includes(id);
  it('keeps a room it may see, and drops ancestors it may not', () => {
    const t: AgendaTask = { ...base, room: dep };
    expect(agendaForClient([t], false, () => true, shownTo(['dep']))[0].room).toEqual({ id: 'dep', name: 'Deploy' });
    expect(agendaForClient([t], false, () => true, shownTo(['dep', 'ex']))[0].room).toEqual(dep);
  });
  it('drops a room hidden from it: the task reads as Ungrouped', () => {
    expect(agendaForClient([{ ...base, room: dep }], false, () => true, shownTo(['ex']))[0]).not.toHaveProperty('room');
  });
  it('this Mac reads every room', () => {
    expect(agendaForClient([{ ...base, room: dep }], true, () => false, shownTo([]))[0].room).toEqual(dep);
  });
});
