/**
 * A robot in the hand: which session, and what letting go would do. The pointer moves `stage.carried`; this looks at it
 * every frame, so the answer also follows a zoom, a glide and rooms that change meanwhile.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useOwnEscape } from '@/hooks/useOwnEscape';
import { carriedTo, dropFor, sameDrop, type Drop } from '@/lib/office/carry';
import { WORKING_ID } from '@/lib/office/layout';
import { homeOf, newRoomName, putDown } from '@/lib/office/putDown';
import { isRoomPurpose } from '@/lib/roomPurpose';
import { useIsRoomWriter } from '@/lib/roomSync';
import { useT } from '@/stores/languageStore';
import { letGo, onEveryFrame, type OfficeStage } from './stage';
import type { OfficeCrew } from './useOfficeCrew';

/** `drop` null: a central, which stays where it is. */
export interface Carry { sessionId: string; drop: Drop | null }

/** The new-room pad under the pointer (NewRoomPads), or whether it is still over the office itself. */
function whatIsAt(surface: HTMLElement, x: number, y: number): { pad: Parameters<typeof dropFor>[3]; onFloor: boolean } {
  const box = surface.getBoundingClientRect();
  const el = document.elementFromPoint(box.left + x, box.top + y);
  const pad = el?.closest<HTMLElement>('[data-room-pad]')?.dataset.roomPad;
  return { pad: pad === 'plain' || isRoomPurpose(pad) ? pad : null, onFloor: el !== null && surface.contains(el) };
}

interface CarryState {
  carry: Carry | null;
  /** Over the robot in the hand. */
  held: { sessionId: string; text: string } | null;
  onLift: (sessionId: string) => 'carry' | 'stay' | 'map';
  onRelease: (dropped: boolean) => void;
}

/** `off`: a call's small view, where nobody is moved. */
export function useCarry(surface: RefObject<HTMLElement | null>, stage: OfficeStage, crew: OfficeCrew | null, off: boolean): CarryState {
  const t = useT();
  const isWriter = useIsRoomWriter();
  const [carry, setCarry] = useState<Carry | null>(null);
  const crewRef = useRef(crew);
  useEffect(() => { crewRef.current = crew; }, [crew]);

  const look = useCallback((): Drop | null => {
    const { carried } = stage;
    const now = crewRef.current;
    if (!carried || !now || !surface.current) return null;
    if (!carried.moved) return { type: 'back' };
    const { pad, onFloor } = whatIsAt(surface.current, carried.x, carried.y);
    return dropFor(now.layout, homeOf(carried.id), carriedTo(carried, stage.view, stage.size), pad, onFloor);
  }, [stage, surface]);

  const putBack = useCallback(() => { letGo(stage); setCarry(null); }, [stage]);
  useOwnEscape(carry !== null, putBack);

  const carrying = carry !== null && carry.drop !== null;
  useEffect(() => {
    if (!carrying) return undefined;
    return onEveryFrame(stage, () => {
      const id = stage.carried?.id;
      // Killed, or gone under another id, while it was in the hand.
      if (!crewRef.current?.people.some((p) => p.id === id)) return putBack();
      const drop = look();
      return setCarry((c) => (c?.drop && drop && !sameDrop(c.drop, drop) ? { ...c, drop } : c));
    });
  }, [carrying, stage, look, putBack]);

  const onLift = useCallback((sessionId: string) => {
    const person = off ? undefined : crewRef.current?.people.find((p) => p.id === sessionId);
    if (!person) return 'map';
    setCarry({ sessionId, drop: person.isCentral ? null : { type: 'back' } });
    return person.isCentral ? 'stay' : 'carry';
  }, [off]);

  const onRelease = useCallback((dropped: boolean) => {
    const id = stage.carried?.id;
    const drop = dropped ? look() : null;
    setCarry(null);
    if (!id || !drop) return;
    const working = crewRef.current?.layout.desks.some((d) => d.id === id && d.roomId === WORKING_ID) ?? false;
    void putDown(id, drop, { isWriter, working, t });
  }, [stage, look, isWriter, t]);

  const words = (drop: Drop | null): string => {
    if (!drop) return t('office.carry.central');
    switch (drop.type) {
      case 'back': return t('office.carry.back');
      case 'stay': return t('office.carry.stay', { name: drop.name });
      case 'new': return t('office.carry.toNew', { name: newRoomName(drop.purpose, t) });
      case 'room': return drop.place.roomId === null ? t('office.carry.toNone') : t('office.carry.to', { name: drop.place.name });
    }
  };
  return { carry, held: carry && { sessionId: carry.sessionId, text: words(carry.drop) }, onLift, onRelease };
}
