/**
 * railLoose — the left rail's heading for sessions in no room (or, in the Projects view, no project; Dec 27 2026).
 * `buildStripItems` lists them bare after the frames, where they read as the last frame's own. The top bar, the flat
 * Recent activity list and the phone keep them bare.
 */
import type { StripItem } from './sessionStrip';
import type { SessionSortMode } from '@/stores/uiStore';
import type { Session } from '@/types';

export type RailItem = StripItem | { type: 'loose'; label: string; sessions: Session[] };

/** Its fold's key: "No room" and "No project" fold apart. */
export const looseFoldKey = (mode: SessionSortMode): string => `loose:${mode}`;

export function withLooseFrame(items: readonly StripItem[], mode: SessionSortMode): RailItem[] {
  if (mode === 'activity' || items.every((i) => i.type === 'session')) return [...items];
  const loose = items.flatMap((i) => (i.type === 'session' ? [i.session] : []));
  if (loose.length === 0) return [...items];
  return [
    ...items.filter((i) => i.type !== 'session'),
    { type: 'loose', label: mode === 'project' ? 'No project' : 'No room', sessions: loose },
  ];
}
