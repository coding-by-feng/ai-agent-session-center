/**
 * The owner's side of peer control (Dec 8 2026, docs/feature/server/peer-control.md): which paired computers' centrals
 * may read the sessions this computer shares. `GET/PUT /api/peer-control/computers`, loopback only: from any other
 * device (or an older server) the list is null and the switch is not drawn.
 */
import { z } from 'zod';

/** `ask` (R2, Dec 10 2026) includes `read`: its centrals may also send a shared session a question and read the answer. */
export type PeerLevel = 'off' | 'read' | 'ask' | 'act';

const ComputerSchema = z.object({
  computerId: z.string(),
  label: z.string(),
  level: z.enum(['off', 'read', 'ask', 'act']),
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

export async function setPeerLevel(computerId: string, level: PeerLevel): Promise<void> {
  const res = await fetch(`/api/peer-control/computers/${encodeURIComponent(computerId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ level }),
  });
  if (!res.ok) throw new Error('Could not change what that computer’s centrals may do here. Try again.');
}
