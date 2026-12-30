/**
 * What a room is for (Dec 30 2026): a name to start with and, in the 3D office, its furniture. Nothing else follows from
 * it: alerts, colour and order are the room's own settings. Pure and import-free: the server's room mirror shares it.
 */
export const ROOM_PURPOSES = ['research', 'testing', 'review', 'writing', 'parked'] as const;
export type RoomPurpose = (typeof ROOM_PURPOSES)[number];

export const PURPOSE_ICONS: Readonly<Record<RoomPurpose, string>> = { research: '🔬', testing: '🧪', review: '👀', writing: '✍️', parked: '☕' };

export const isRoomPurpose = (value: unknown): value is RoomPurpose => (ROOM_PURPOSES as readonly unknown[]).includes(value);

/** The name, or the name with the first free number behind it: "Research", then "Research 2". */
export function freeRoomName(name: string, rooms: readonly { name: string }[]): string {
  const taken = new Set(rooms.map((r) => r.name.trim().toLowerCase()));
  let n = 1;
  while (taken.has((n === 1 ? name : `${name} ${n}`).toLowerCase())) n += 1;
  return n === 1 ? name : `${name} ${n}`;
}
/** A room without a purpose: "Room 4" in a list of three, or the next number nobody uses. */
export function plainRoomName(word: string, rooms: readonly { name: string }[]): string {
  const taken = new Set(rooms.map((r) => r.name.trim().toLowerCase()));
  let n = rooms.length + 1;
  while (taken.has(`${word} ${n}`.toLowerCase())) n += 1;
  return `${word} ${n}`;
}
