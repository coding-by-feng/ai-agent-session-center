/**
 * phoneSyncNow.ts — RESOURCES Cloud sync's "Sync now" on a phone (Dec 19 2026, plan D13), through the Mac:
 *
 *   GET  /api/phone-resources/sync        the Mac's sync state over what this phone may see (+ its connection name)
 *   POST /api/phone-resources/sync-now    { binding } → { jobs, skipped }
 *
 * Conflicts (changed in both places) and memory need a choice or an OK on the desktop, so a phone run skips
 * them; `summarizePhoneSync` counts them apart so the row can say so.
 */
import { z } from 'zod';
import { SYNC_STATES } from '@/types/cloudResources';
import type { PhoneSyncNowResult } from '@/types/phoneResources';
import { ACTION_UNREACHABLE, ACTION_UNSUPPORTED, PhoneActionError } from './phoneProjectActions';

const SyncSchema = z.object({
  connected: z.boolean(),
  problem: z.string().max(400).nullable(),
  items: z.array(z.object({ state: z.enum(SYNC_STATES), memory: z.boolean() }).loose()).max(10_000),
  binding: z.string().regex(/^[a-f0-9]{32}$/).nullable().optional().catch(undefined),
}).loose();

const ResultSchema = z.object({
  jobs: z.array(z.object({ id: z.string().max(64), kind: z.string().max(64), state: z.string().max(32) })).max(4),
  skipped: z.array(z.object({ resourceId: z.string().max(256), name: z.string().max(256), reason: z.string().max(4096) })).max(10_000),
});

const RefusalSchema = z.object({ error: z.string().max(4096), code: z.string().max(64).optional() });

export interface PhoneSyncSummary {
  connected: boolean;
  problem: string | null;
  /** Null from a Mac too old to take Sync now from a phone. */
  binding: string | null;
  /** Would move now without a choice. */
  waiting: number;
  /** Needs the desktop: a conflict, or memory waiting for its OK. */
  needsDesktop: number;
}

const MOVES = new Set(['local-changed', 'cloud-newer', 'cloud-only']);

export function summarizePhoneSync(data: z.infer<typeof SyncSchema>): PhoneSyncSummary {
  let waiting = 0;
  let needsDesktop = 0;
  for (const item of data.items) {
    if (item.state === 'conflict' || (item.memory && MOVES.has(item.state))) needsDesktop += 1;
    else if (MOVES.has(item.state)) waiting += 1;
  }
  return { connected: data.connected, problem: data.problem, binding: data.binding ?? null, waiting, needsDesktop };
}

export async function fetchPhoneSyncSummary(signal?: AbortSignal): Promise<PhoneSyncSummary | null> {
  const res = await fetch('/api/phone-resources/sync', { cache: 'no-store', signal });
  if (!res.ok) return null;
  const parsed = SyncSchema.safeParse(await res.json().catch(() => null));
  return parsed.success ? summarizePhoneSync(parsed.data) : null;
}

export async function runPhoneSyncNow(binding: string): Promise<PhoneSyncNowResult> {
  let res: Response;
  try {
    res = await fetch('/api/phone-resources/sync-now', {
      method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ binding }),
    });
  } catch {
    throw new PhoneActionError(ACTION_UNREACHABLE);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const refusal = RefusalSchema.safeParse(body);
    if (res.status === 404 && !(refusal.success && refusal.data.code)) throw new PhoneActionError(ACTION_UNSUPPORTED, null, 404);
    throw new PhoneActionError(refusal.success ? refusal.data.error : ACTION_UNREACHABLE, refusal.success ? refusal.data.code ?? null : null, res.status);
  }
  const parsed = ResultSchema.safeParse(body);
  if (!parsed.success) throw new PhoneActionError(ACTION_UNREACHABLE);
  return parsed.data;
}
