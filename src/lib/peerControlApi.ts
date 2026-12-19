/**
 * The owner's side of peer control (Dec 8 2026, docs/feature/server/peer-control.md): which paired computers' centrals
 * may read the sessions this computer shares. `GET/PUT /api/peer-control/computers`, loopback only: from any other
 * device (or an older server) the list is null and the switch is not drawn.
 */
import { z } from 'zod';

/**
 * One ladder, each level including the ones before it: `ask` (R2, Dec 10 2026) sends prompts, `act` (R3) changes a
 * session, `manage` (Dec 19 2026) ends, archives, restarts or switches its agent.
 */
export const PEER_LEVELS = ['off', 'read', 'ask', 'act', 'manage'] as const;
export type PeerLevel = (typeof PEER_LEVELS)[number];

const ComputerSchema = z.object({
  computerId: z.string(),
  label: z.string(),
  /** Its centrals' level. */
  level: z.enum(PEER_LEVELS),
  /** Dec 19 2026: a person at that computer's window. Absent from an older server. */
  people: z.enum(PEER_LEVELS).optional(),
  origin: z.enum(['account', 'code']).optional(),
  lastSeenAt: z.number().nullable(),
  lastUsedAt: z.number().nullable(),
});
export type PeerComputer = z.infer<typeof ComputerSchema>;

const ListSchema = z.object({ success: z.literal(true), data: z.object({ computers: z.array(ComputerSchema) }) });

/** Each paired computer's level by its device id; null when this server or this device can't say. */
export async function loadPeerLevels(signal?: AbortSignal): Promise<Map<string, PeerComputer> | null> {
  try {
    const res = await fetch('/api/peer-control/computers', { signal });
    if (!res.ok) return null;
    const parsed = ListSchema.safeParse(await res.json());
    return parsed.success ? new Map(parsed.data.data.computers.map((c) => [c.computerId, c])) : null;
  } catch {
    return null;
  }
}

/** Set its centrals' level (`level`) or its people's (`people`). */
export async function setPeerLevel(computerId: string, change: { level?: PeerLevel; people?: PeerLevel }): Promise<void> {
  const res = await fetch(`/api/peer-control/computers/${encodeURIComponent(computerId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
  if (!res.ok) throw new Error('Could not change what that computer may do here. Try again.');
}
