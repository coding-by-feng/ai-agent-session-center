// test/mcp/policySubRooms.test.ts — sub-rooms and room centrals (Dec 14 2026): a room central's scope is its room, its
// sub-rooms and its own workers; a parent room central may not type into a session in a sub-room that has its own live
// room central (it hands the task down to that central instead); and a parent room central may hand a task down to its
// sub-room's central, never to any other room central.
import { describe, expect, it, vi } from 'vitest';
import type { Room } from '../../src/types/room.js';
import type { Session } from '../../src/types/session.js';
import { assertMayHandOff, assertMaySteer, SteerRefusal, type SteerContext } from '../../server/mcp/policy.js';
import { isInScope } from '../../server/mcp/scope.js';
import { subRoomCentralOf } from '../../server/mcp/subRoomCentral.js';
import type { CentralRecord } from '../../server/mcp/types.js';
import { makeCentral, makeSession, NOW } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

const room = (id: string, sessionIds: string[], parentId?: string): Room => ({
  id,
  name: `Room ${id}`,
  sessionIds,
  collapsed: false,
  createdAt: 0,
  ...(parentId === undefined ? {} : { parentId }),
});

const ROOMS: Room[] = [room('p', ['a']), room('c', ['b'], 'p'), room('x', ['z'])];

const steerCtx = (over: Partial<SteerContext> = {}): SteerContext => ({
  inScope: () => true,
  controller: () => null,
  isLocked: () => false,
  isOpsTerminal: () => false,
  now: () => NOW,
  ...over,
});

const worker = (id: string): Session => makeSession(id, { terminalId: `term-${id}`, status: 'waiting' });

const parentCentral = makeCentral('room', 'p', { centralId: 'central-p', terminalId: 'term-cp' });
const childCentral = makeCentral('room', 'c', { centralId: 'central-c', terminalId: 'term-cc' });
const otherCentral = makeCentral('room', 'x', { centralId: 'central-x', terminalId: 'term-cx' });

const cardOf = (child: CentralRecord): Session =>
  makeSession(`card-${child.centralId}`, {
    terminalId: child.terminalId,
    status: 'waiting',
    central: { centralId: child.centralId, kind: child.kind, scopeRef: child.scopeRef },
  });

function steerRefusal(central: CentralRecord, session: Session, ctx: SteerContext): SteerRefusal {
  try {
    assertMaySteer(central, session, ctx);
  } catch (err) {
    if (err instanceof SteerRefusal) return err;
    throw err;
  }
  throw new Error('assertMaySteer let the session through');
}

describe('a room central’s scope takes in its sub-rooms', () => {
  const parent = { centralId: 'central-p', kind: 'room' as const, scopeRef: 'p' };
  const child = { centralId: 'central-c', kind: 'room' as const, scopeRef: 'c' };

  it('the parent sees its own room’s sessions, its sub-room’s, and its own workers; not another room’s', () => {
    expect(isInScope(parent, worker('a'), ROOMS)).toBe(true);
    expect(isInScope(parent, worker('b'), ROOMS)).toBe(true);
    expect(isInScope(parent, worker('w'), ROOMS, (s) => s.sessionId === 'w')).toBe(true);
    expect(isInScope(parent, worker('z'), ROOMS)).toBe(false);
  });

  it('a sub-room’s central sees its own room only, never its parent’s', () => {
    expect(isInScope(child, worker('b'), ROOMS)).toBe(true);
    expect(isInScope(child, worker('a'), ROOMS)).toBe(false);
  });
});

describe('subRoomCentralOf', () => {
  const centrals = [parentCentral, childCentral, otherCentral];

  it('names the live central of the sub-room that lists the session, for its parent’s central', () => {
    expect(subRoomCentralOf(parentCentral, worker('b'), ROOMS, centrals)?.centralId).toBe('central-c');
  });

  // Dec 17 2026: any depth. The nearest room with its own central, between the session and the caller, drives it.
  it('hands down to the nearest central below the caller, at any depth', () => {
    const deep = [...ROOMS, room('g', ['y'], 'c'), room('h', ['w'], 'g')];
    const grandCentral = makeCentral('room', 'g', { centralId: 'central-g', terminalId: 'term-cg' });
    expect(subRoomCentralOf(parentCentral, worker('w'), deep, [parentCentral, childCentral, grandCentral])?.centralId).toBe('central-g');
    expect(subRoomCentralOf(parentCentral, worker('w'), deep, [parentCentral, childCentral])?.centralId).toBe('central-c');
    expect(subRoomCentralOf(childCentral, worker('w'), deep, [parentCentral, childCentral, grandCentral])?.centralId).toBe('central-g');
    expect(subRoomCentralOf(grandCentral, worker('y'), deep, [parentCentral, childCentral, grandCentral])).toBeNull();
  });

  it('is null for a session in the caller’s own room, a sub-room with no central, or a caller that is not its parent', () => {
    expect(subRoomCentralOf(parentCentral, worker('a'), ROOMS, centrals)).toBeNull();
    expect(subRoomCentralOf(parentCentral, worker('b'), ROOMS, [parentCentral])).toBeNull();
    expect(subRoomCentralOf(otherCentral, worker('b'), ROOMS, centrals)).toBeNull();
    expect(subRoomCentralOf(makeCentral(), worker('b'), ROOMS, centrals)).toBeNull();
  });
});

describe('hand-down: a parent room central types into a sub-room only through its central', () => {
  it('refuses DENIED, naming the sub-room central to hand the task to', () => {
    const ctx = steerCtx({ subRoomCentral: () => childCentral });
    const err = steerRefusal(parentCentral, worker('b'), ctx);
    expect(err.code).toBe('DENIED');
    expect(err.hint).toContain('task_delegate');
    expect(err.hint).toContain('central-c');
  });

  it('lets the session through when its sub-room has no live central', () => {
    expect(() => assertMaySteer(parentCentral, worker('b'), steerCtx({ subRoomCentral: () => null }))).not.toThrow();
  });

  it('a parent room central may hand a task to its sub-room’s central, never to another room’s', () => {
    const ctx = steerCtx({ parentRoomId: (id) => ROOMS.find((r) => r.id === id)?.parentId ?? null });
    expect(() => assertMayHandOff(parentCentral, childCentral, cardOf(childCentral), ctx)).not.toThrow();
    expect(() => assertMayHandOff(parentCentral, otherCentral, cardOf(otherCentral), ctx)).toThrow(SteerRefusal);
    expect(() => assertMayHandOff(childCentral, parentCentral, cardOf(parentCentral), ctx)).toThrow(SteerRefusal);
  });
});
