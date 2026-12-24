// notifications/computerWatch.ts — paired computers' waits for the notifications center (Dec 21 2026).
//
// Every COMPUTER_WATCH_POLL_MS this Mac reads each active paired computer's shared sessions (its Peer Control's
// /sessions, as a person, the read the strip's remote cards make) and hands the rows to the tracker. Only the desktop
// app has paired computers (`peerAccess()` is null elsewhere), so a headless server never polls. One read per
// computer at a time; that computer's activity log coalesces the repeats into one row.

import { z } from 'zod';
import type { PeerAccess, PeerInfo } from '../peers/peerAccess.js';
import type { PeerResult } from '../peers/peerClient.js';
import type { ComputerRow, NotificationTracker } from './notificationTracker.js';

export const COMPUTER_WATCH_POLL_MS = 20_000;

const RowSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().max(500),
  status: z.string().max(40),
  proceed: z.boolean().optional().default(false),
  request: z.object({ kind: z.enum(['permission', 'question', 'plan']), tool: z.string().max(200) }).passthrough().nullable().optional().default(null),
}).passthrough();

const ListSchema = z.object({ sessions: z.array(z.unknown()).max(1000) }).passthrough();

/** The rows a /sessions answer holds, skipping any that don't parse; null when the answer itself doesn't. */
export function parseComputerRows(data: unknown): ComputerRow[] | null {
  const list = ListSchema.safeParse(data);
  if (!list.success) return null;
  return list.data.sessions.flatMap((raw) => {
    const row = RowSchema.safeParse(raw);
    if (!row.success) return [];
    const { id, title, status, proceed, request } = row.data;
    return [{ id, title, status, proceed, request: request ? { kind: request.kind, tool: request.tool } : null }];
  });
}

export interface ComputerWatchDeps {
  tracker: NotificationTracker;
  access(): PeerAccess | null;
  get(access: PeerAccess, peer: PeerInfo, path: string): Promise<PeerResult<unknown>>;
  pollMs?: number;
}

/** One round: read every active computer. Exported for tests. */
export async function watchComputersOnce(deps: ComputerWatchDeps): Promise<void> {
  const access = deps.access();
  const peers = access ? access.list().filter((p) => p.status === 'active') : [];
  deps.tracker.keepComputers(new Set(peers.map((p) => p.id)));
  if (!access) return;
  await Promise.all(peers.map(async (peer) => {
    let rows: ComputerRow[] | null = null;
    try {
      const r = await deps.get(access, peer, '/sessions');
      rows = r.ok ? parseComputerRows(r.data) : null;
    } catch {
      rows = null;
    }
    deps.tracker.observeComputer({ id: peer.id, name: peer.name }, rows);
  }));
}

export function startComputerWatch(deps: ComputerWatchDeps): () => void {
  let running = false;
  const tick = (): void => {
    if (running) return;
    running = true;
    watchComputersOnce(deps).catch(() => undefined).finally(() => { running = false; });
  };
  const timer = setInterval(tick, deps.pollMs ?? COMPUTER_WATCH_POLL_MS);
  timer.unref?.();
  tick();
  return () => clearInterval(timer);
}
