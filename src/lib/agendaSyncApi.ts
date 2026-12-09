// agendaSyncApi.ts — the dashboard's calls to the Mac's agenda cloud sync (Dec 8 2026,
// server/cloud/agendaSyncRouter.ts). Reachable only on the Mac that runs AASC: the RESOURCES gate answers a plain
// 404 to every other device.
import { z } from 'zod';
import type { AgendaSyncMode, AgendaSyncStatus } from '@/types/agendaSync';

const StatusSchema: z.ZodType<AgendaSyncStatus> = z.object({
  state: z.enum(['off', 'synced', 'pending', 'offline', 'paused', 'needs-sign-in', 'unsupported']),
  account: z.object({ backendOrigin: z.string(), accountId: z.string() }).nullable(),
  lastSyncAt: z.number().nullable(),
  pending: z.number().int().nonnegative(),
  unsendable: z.number().int().nonnegative(),
  message: z.string().nullable(),
  accountChanged: z.boolean(),
});

export class AgendaSyncApiError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

async function call(path: string, method: 'GET' | 'POST', body?: unknown, signal?: AbortSignal): Promise<AgendaSyncStatus> {
  const response = await fetch(`/api/resources/cloud/agenda${path}`, {
    method,
    signal,
    ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) } : {}),
  });
  let envelope: { success?: unknown; data?: unknown; error?: { code?: unknown; message?: unknown } };
  try {
    envelope = await response.json();
  } catch {
    throw new AgendaSyncApiError('unavailable', response.status === 404 ? 'Agenda sync is set on the Mac that runs AASC.' : 'Agenda sync didn’t answer.');
  }
  if (!response.ok || envelope.success !== true) {
    const code = typeof envelope.error?.code === 'string' ? envelope.error.code : 'agenda_sync_failed';
    const message = typeof envelope.error?.message === 'string' ? envelope.error.message : 'Agenda sync failed.';
    throw new AgendaSyncApiError(code, message);
  }
  return StatusSchema.parse(envelope.data);
}

export const agendaSyncApi = {
  status: (signal?: AbortSignal) => call('', 'GET', undefined, signal),
  enable: (mode: AgendaSyncMode) => call('/enable', 'POST', { mode }),
  disable: () => call('/disable', 'POST'),
  syncNow: () => call('/sync', 'POST'),
};
