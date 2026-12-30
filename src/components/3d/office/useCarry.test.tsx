import { act, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { grab } from '@/lib/office/carry';
import { officeLayout } from '@/lib/office/layout';
import type { OfficePerson } from '@/lib/office/people';
import { project } from '@/lib/office/view';
import { useRoomStore } from '@/stores/roomStore';
import { createStage, resize, type OfficeStage } from './stage';
import { useCarry } from './useCarry';
import type { OfficeCrew } from './useOfficeCrew';

const put = vi.hoisted(() => ({ putDown: vi.fn() }));
vi.mock('@/lib/office/putDown', async (original) => ({ ...(await original<object>()), ...put }));

const person = (id: string, over: Partial<OfficePerson> = {}) => ({ id, title: id, isCentral: false, ...over }) as OfficePerson;
const crew = (people: OfficePerson[]): OfficeCrew => ({
  layout: officeLayout({ rooms: ['a', 'b'].map((id) => ({ id, name: id.toUpperCase(), groups: [{ id, name: id, ids: id === 'a' ? ['s1'] : ['s2', 's3'] }] })), central: { name: 'Central', ids: ['hq'] } }),
  members: [], links: [], people,
});
const everyone = [person('s1'), person('s2'), person('hq', { isCentral: true })];
const room = (id: string, sessionIds: string[]) => ({ id, name: id, sessionIds, collapsed: false, createdAt: 1 });
let el: HTMLElement;
let stage: OfficeStage;
let under: Element | null;
const over = (id: string) => {
  const desk = crew(everyone).layout.desks.find((d) => d.id === id)!;
  const p = project(stage.view, stage.size, [desk.x, 0, desk.z]);
  stage.carried = { ...grab({ id: 's1', x: desk.x, y: 0, z: desk.z, grow: 1 }, stage.view, stage.size, p.x, p.y), moved: true };
  act(() => stage.listeners.forEach((f) => f()));
};
const setup = (off = false) => renderHook(({ people }) => useCarry({ current: el }, stage, crew(people), off), { initialProps: { people: everyone } });

beforeEach(() => {
  vi.clearAllMocks();
  el = document.body.appendChild(document.createElement('div'));
  under = el;
  document.elementFromPoint = () => under;
  stage = createStage();
  resize(stage, { width: 900, height: 600 });
  useRoomStore.setState({ rooms: [room('a', ['s1']), room('b', ['s2', 's3'])] });
});
afterEach(() => el.remove());

describe('useCarry', () => {
  it('says where it goes, and puts it down there', () => {
    const { result } = setup();
    act(() => { expect(result.current.onLift('s1')).toBe('carry'); });
    over('s1');
    expect(result.current.held?.text).toBe('Stay in A');
    over('s2');
    expect(result.current.held).toEqual({ sessionId: 's1', text: 'Move to B' });
    act(() => result.current.onRelease(true));
    expect(put.putDown).toHaveBeenCalledWith('s1', expect.objectContaining({ type: 'room', place: expect.objectContaining({ roomId: 'b' }) }), expect.objectContaining({ working: false }));
    expect(result.current.carry).toBeNull();
  });

  it('makes a room on a pad, and does nothing off the office', () => {
    const { result } = setup();
    act(() => { result.current.onLift('s1'); });
    const pad = document.body.appendChild(document.createElement('div'));
    pad.dataset.roomPad = 'writing';
    under = pad;
    over('s2');
    expect(result.current.held?.text).toBe('New room: Writing');
    under = document.body;
    over('s2');
    expect(result.current.held?.text).toBe('Let go to put it back');
    pad.remove();
  });

  it('puts it back when it is let go where it was taken, whatever the shifted view brought under it', () => {
    const { result } = setup();
    act(() => { result.current.onLift('s1'); });
    over('s2');
    stage.carried = { ...stage.carried!, moved: false };
    act(() => stage.listeners.forEach((f) => f()));
    expect(result.current.held?.text).toBe('Let go to put it back');
    act(() => result.current.onRelease(true));
    expect(put.putDown).toHaveBeenCalledWith('s1', { type: 'back' }, expect.anything());
  });

  it('goes back on Escape, and letting go after it changes nothing', () => {
    const { result } = setup();
    act(() => { result.current.onLift('s1'); });
    over('s2');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect([result.current.carry, stage.carried]).toEqual([null, null]);
    act(() => result.current.onRelease(true));
    expect(put.putDown).not.toHaveBeenCalled();
  });

  it('goes when its session goes', () => {
    const { result, rerender } = setup();
    act(() => { result.current.onLift('s1'); });
    over('s2');
    rerender({ people: everyone.slice(1) });
    act(() => stage.listeners.forEach((f) => f()));
    expect([result.current.carry, stage.carried]).toEqual([null, null]);
  });

  it('keeps a central in Central, and moves nobody in a call', () => {
    const { result } = setup();
    act(() => { expect(result.current.onLift('hq')).toBe('stay'); });
    expect(result.current.held?.text).toBe('Centrals stay in Central');
    act(() => result.current.onRelease(true));
    expect(put.putDown).not.toHaveBeenCalled();
    expect(setup(true).result.current.onLift('s1')).toBe('map');
  });
});
