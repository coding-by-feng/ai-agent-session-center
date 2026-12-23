// handOffChain.ts — how deep a chain of hand-offs between centrals runs (Dec 23 2026).
//
// A central hands work only DOWN (policy.ts `assertMayHandOff`: a global central to a room or project central, a room
// central to its sub-room's central), so hand-offs never loop. Sub-rooms nest to any depth, though, so a chain could
// run as deep as the rooms do: Global → Payments → Payments/API → Payments/API/Auth … Each step is another agent
// reading another agent's words. A chain stops at MAX_CHAIN_CENTRALS: a central that is itself working on a task handed
// down from a central that is itself working on one may not hand the work further.
//
// The depth is read from the links into a central's terminal: another central's open task there, or a prompt another
// central typed there in the last 30 minutes (`notePromptHop`). `handOffDepth` is pure: the caller hands in the live
// centrals and the links.

import type { TaskRecord } from './ledgerTypes.js';
import type { CentralRecord } from './types.js';

/** The most centrals one chain of hand-offs takes in, the first included (Global → room → sub-room). */
export const MAX_CHAIN_CENTRALS = 3;

/**
 * How long a prompt one central typed into another's card counts as a link of a chain: a prompt leaves no task, so
 * without this a chain of prompt_send hops would never be counted (security review, Dec 23 2026).
 */
export const PROMPT_HOP_TTL_MS = 30 * 60_000;

/** The prompts centrals typed into other centrals' terminals: terminal id → central id → when. In memory only. */
const promptHops = new Map<string, Map<string, number>>();

/** Notes that `fromCentralId` typed a prompt into the central running in `toTerminalId` at `at`. */
export function notePromptHop(fromCentralId: string, toTerminalId: string, at: number): void {
  const into = new Map(promptHops.get(toTerminalId) ?? []);
  into.set(fromCentralId, at);
  promptHops.set(toTerminalId, into);
}

/** The prompt hops still counted at `now`, as links (`centralId` typed into `terminalId`); older ones are forgotten. */
export function recentPromptHops(now: number): Array<{ centralId: string; terminalId: string }> {
  const links: Array<{ centralId: string; terminalId: string }> = [];
  for (const [terminalId, from] of [...promptHops]) {
    const kept = new Map([...from].filter(([, at]) => now - at < PROMPT_HOP_TTL_MS));
    if (kept.size === 0) promptHops.delete(terminalId);
    else promptHops.set(terminalId, kept);
    for (const centralId of kept.keys()) links.push({ centralId, terminalId });
  }
  return links;
}

/** Tests only. */
export function clearPromptHopsForTest(): void {
  promptHops.clear();
}

/**
 * How many centrals stand in the chain that ends at `centralId`, itself included: 1 when no open task of another
 * central is in its terminal, else one more than the deepest of the centrals whose open task is there. Cycle-safe.
 */
export function handOffDepth(
  centralId: string,
  centrals: readonly Pick<CentralRecord, 'centralId' | 'terminalId'>[],
  openTasks: readonly Pick<TaskRecord, 'centralId' | 'terminalId'>[],
  seen: ReadonlySet<string> = new Set(),
): number {
  const record = centrals.find((c) => c.centralId === centralId);
  if (record === undefined || record.terminalId === null) return 1;
  const past = new Set([...seen, centralId]);
  const givers = new Set(
    openTasks.filter((t) => t.terminalId === record.terminalId && !past.has(t.centralId)).map((t) => t.centralId),
  );
  let deepest = 0;
  for (const giver of givers) deepest = Math.max(deepest, handOffDepth(giver, centrals, openTasks, past));
  return 1 + deepest;
}
