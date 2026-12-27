import { describe, it, expect } from 'vitest';
import type { Session } from '@/types';
import type { StripItem } from './sessionStrip';
import { looseFoldKey, withLooseFrame } from './railLoose';

const s = (sessionId: string) => ({ sessionId }) as Session;
const loose = (id: string): StripItem => ({ type: 'session', session: s(id) });
const room = { type: 'room', room: { id: 'r' }, sessions: [], color: '#fff' } as unknown as StripItem;
const pinned = { type: 'pinned', sessions: [s('a')] } as unknown as StripItem;

describe('withLooseFrame', () => {
  it('folds No room and No project apart', () => {
    expect(looseFoldKey('room')).not.toBe(looseFoldKey('project'));
  });

  it('puts the sessions in no room under one heading, last', () => {
    expect(withLooseFrame([room, loose('a'), loose('b')], 'room')).toEqual([room, { type: 'loose', label: 'No room', sessions: [s('a'), s('b')] }]);
    expect(withLooseFrame([room, loose('a')], 'project').at(-1)).toMatchObject({ label: 'No project' });
  });
  it('also under a built-in frame alone, whose own cards they would look like', () => {
    expect(withLooseFrame([pinned, loose('a')], 'room').at(-1)).toMatchObject({ type: 'loose' });
  });
  it('draws no heading in the flat list, with no frame above, or with nothing loose', () => {
    expect(withLooseFrame([room, loose('a')], 'activity')).toEqual([room, loose('a')]);
    expect(withLooseFrame([loose('a')], 'room')).toEqual([loose('a')]);
    expect(withLooseFrame([room], 'room')).toEqual([room]);
  });
});
