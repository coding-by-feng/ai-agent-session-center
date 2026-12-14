/**
 * syncPlan — what the Library bulk bar's Sync now can do with each selected resource (Dec 7 2026):
 * a resource changed on one side moves at once; one changed in both places, or a memory file,
 * needs the user first (its own dialog). Synced, stopped, removed and blocked ones are left out.
 */
import type { SyncItem } from '@/types/cloudResources';

/** States Sync now moves without asking (a memory file still needs its OK). */
const MOVES: readonly SyncItem['state'][] = ['local-changed', 'cloud-newer'];

export function syncPlan(items: readonly SyncItem[]): { moving: SyncItem[]; asks: SyncItem[] } {
  const moving = items.filter((i) => MOVES.includes(i.state) && !i.memory);
  const asks = items.filter((i) => i.state === 'conflict' || (i.memory && MOVES.includes(i.state)));
  return { moving, asks };
}
