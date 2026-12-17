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

/**
 * The Sync tab's Sync now (Dec 17 2026): every saved resource, so one saved on another device and
 * not here yet (`cloud-only`) is installed too. The Library bulk bar never sees those: a selection
 * holds only resources already on this device.
 */
const MOVES_ALL: readonly SyncItem['state'][] = ['local-changed', 'cloud-newer', 'cloud-only'];

export function syncAllPlan(items: readonly SyncItem[]): { moving: SyncItem[]; asks: SyncItem[] } {
  const moving = items.filter((i) => MOVES_ALL.includes(i.state) && !i.memory);
  const asks = items.filter((i) => i.state === 'conflict' || (i.memory && MOVES_ALL.includes(i.state)));
  return { moving, asks };
}

/** How many saved resources still have to move (the Sync tab's badge). */
export function syncToDo(items: readonly SyncItem[]): number {
  const { moving, asks } = syncAllPlan(items);
  return moving.length + asks.length;
}
