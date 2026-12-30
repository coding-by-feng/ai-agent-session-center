import { describe, expect, it } from 'vitest';
import { PURPOSE_ICONS, ROOM_PURPOSES, freeRoomName, isRoomPurpose, plainRoomName } from './roomPurpose';

const named = (...names: string[]) => names.map((name) => ({ name }));

describe('room purposes', () => {
  it('knows its own and nothing else', () => {
    expect(ROOM_PURPOSES.every(isRoomPurpose)).toBe(true);
    expect([undefined, null, '', 'Research', 'toString'].some(isRoomPurpose)).toBe(false);
    expect(new Set(Object.values(PURPOSE_ICONS)).size).toBe(ROOM_PURPOSES.length);
  });

  it('gives a new room a name nobody has, whatever the case', () => {
    expect(freeRoomName('Research', named('AASC'))).toBe('Research');
    expect(freeRoomName('Research', named('research '))).toBe('Research 2');
    expect(freeRoomName('Research', named('Research', 'Research 2'))).toBe('Research 3');
    expect(plainRoomName('Room', named('a', 'b'))).toBe('Room 3');
    expect(plainRoomName('Room', named('a', 'Room 3'))).toBe('Room 4');
  });
});
