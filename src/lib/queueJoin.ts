/**
 * queueJoin.ts — two queues that turn out to be one session's, made one (Dec 24 2026).
 *
 * A card changes its id when its agent goes on with another conversation: `claude --resume` in a fresh terminal, or
 * `/resume` typed in it. Both ids can hold a queue then. The window (queueStore.migrateSession) and the Mac
 * (server/db.ts `migrateSessionId`) join them by the same rule, so neither loses a prompt, nor do they disagree.
 *
 * Pure, and imported by the server: relative imports only.
 */

const idOf = (item: unknown): unknown => (typeof item === 'object' && item !== null ? (item as { id?: unknown }).id : undefined);

/** `there` in its order, then what only `moved` has. A prompt in both is `moved`'s copy: the one on the card in use. */
export function joinQueues<T>(there: readonly T[], moved: readonly T[]): T[] {
  const byId = new Map(moved.map((item) => [idOf(item), item]));
  const known = new Set(there.map(idOf));
  const joined = [
    ...there.map((item) => (idOf(item) === undefined ? item : byId.get(idOf(item)) ?? item)),
    ...moved.filter((item) => idOf(item) === undefined || !known.has(idOf(item))),
  ];
  return joined.map((item, position) => (typeof item === 'object' && item !== null ? { ...item, position } : item));
}
