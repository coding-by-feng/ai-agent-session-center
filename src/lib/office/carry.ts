/**
 * Carrying a robot to another room (Dec 30 2026): where the carried robot is, what it is over, and what letting go
 * there does. Pure, so the scene only reports the pointer and draws the answer.
 */
import type { RoomPurpose } from '@/lib/roomPurpose';
import { CENTRAL_ID, WORKING_ID, type Box, type FreeDesk, type OfficeLayout } from './layout';
import { NO_ROOM_ID } from './people';
import { groundAt, project, type OfficeViewState, type RobotSpot, type Size } from './view';

/** A robot in the hand: the pointer, in the scene's own pixels, and how far from it the robot's place on the floor lies, in world units, so it neither jumps when it is taken nor slips away while the view zooms. `from`: where it was taken. `moved`: it has been carried a way from there; until then letting go puts it back, because the view shifts to make room for the pads and another room can come to lie under a hand that never moved. */
export interface Carried { id: string; x: number; y: number; gripX: number; gripY: number; from: { x: number; y: number }; moved: boolean }

/** Further than a hand trembles, in pixels. */
const MOVED_PX = 16;

export function grab(spot: RobotSpot, view: OfficeViewState, size: Size, x: number, y: number): Carried {
  const feet = project(view, size, [spot.x, 0, spot.z]);
  return { id: spot.id, x, y, gripX: (feet.x - x) / view.zoom, gripY: (feet.y - y) / view.zoom, from: { x, y }, moved: false };
}

export const carryOn = (carried: Carried, x: number, y: number): Carried =>
  ({ ...carried, x, y, moved: carried.moved || Math.hypot(x - carried.from.x, y - carried.from.y) >= MOVED_PX });

/** The point of the floor under the carried robot. */
export const carriedTo = ({ x, y, gripX, gripY }: Carried, view: OfficeViewState, size: Size): { x: number; z: number } =>
  groundAt(view, size, x + gripX * view.zoom, y + gripY * view.zoom);

/** A room, a sub-room's part of one, or the area for sessions in no room (`roomId` null). */
export interface Place { roomId: string | null; name: string; box: Box; free: FreeDesk | null }

/** From here on, in front of a sub-room's divider, the floor is the sub-room's. */
const DIVIDER_BACK = 0.12;

/** Every place a session can be put. Central and Working fill by themselves, so they are none. */
export function placesOf(layout: OfficeLayout): Place[] {
  return layout.rooms.filter((r) => r.id !== CENTRAL_ID && r.id !== WORKING_ID).flatMap((room) => {
    const lines = layout.dividers.filter((d) => d.roomId === room.id).sort((a, b) => a.z - b.z);
    const parts = [{ id: room.id, name: room.name, top: room.z - room.d / 2 }, ...lines.map((d) => ({ id: d.id, name: d.name, top: d.z - DIVIDER_BACK }))];
    return parts.map(({ id, name, top }, i): Place => {
      const bottom = parts[i + 1]?.top ?? room.z + room.d / 2;
      return { roomId: id === NO_ROOM_ID ? null : id, name, box: { x: room.x, z: (top + bottom) / 2, w: room.w, d: bottom - top }, free: layout.free.find((f) => f.groupId === id) ?? null };
    });
  });
}

export const placeAt = (layout: OfficeLayout, x: number, z: number): Place | null =>
  placesOf(layout).find(({ box }) => Math.abs(x - box.x) <= box.w / 2 && Math.abs(z - box.z) <= box.d / 2) ?? null;

/** What letting go now does. `stay`: it is over its own room. `back`: over nothing that takes it. */
export type Drop =
  | { type: 'room'; place: Place }
  | { type: 'new'; purpose: RoomPurpose | null }
  | { type: 'stay'; name: string }
  | { type: 'back' };

/** `pad`: the new-room pad under the pointer; `onFloor` false: the pointer is off the office. `home`: the room it is in now. */
export function dropFor(layout: OfficeLayout, home: string | null, at: { x: number; z: number }, pad: RoomPurpose | 'plain' | null, onFloor = true): Drop {
  if (pad) return { type: 'new', purpose: pad === 'plain' ? null : pad };
  const place = onFloor ? placeAt(layout, at.x, at.z) : null;
  if (!place) return { type: 'back' };
  return place.roomId === home ? { type: 'stay', name: place.name } : { type: 'room', place };
}

/** Is it still the same answer? The scene asks every frame and draws only a new one. */
export const sameDrop = (a: Drop, b: Drop): boolean => JSON.stringify(a) === JSON.stringify(b);
