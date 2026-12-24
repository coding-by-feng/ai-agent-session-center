/**
 * runModeApi.ts — change a running Claude's run mode (AA, Dec 24 2026): Shift+Tab pressed and read back by the server
 * (server/runModeRouter.ts), or a restart for Bypass, which Claude has only when it was started with it. Never throws.
 */
import type { SwitchableMode } from '@/lib/runMode';

export type RunModeReply = { ok: true } | { ok: false; error: string };

const UNREACHABLE = 'Couldn’t reach your Mac. Check the connection and try again.';

async function post(url: string, body: unknown): Promise<RunModeReply> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return { ok: true };
    const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return { ok: false, error: typeof reply?.error === 'string' ? reply.error : 'Couldn’t change the run mode' };
  } catch {
    return { ok: false, error: UNREACHABLE };
  }
}

export const changeRunMode = (sessionId: string, mode: SwitchableMode): Promise<RunModeReply> =>
  post(`/api/sessions/${encodeURIComponent(sessionId)}/run-mode`, { mode });

export const restartInBypass = (sessionId: string): Promise<RunModeReply> =>
  post(`/api/sessions/${encodeURIComponent(sessionId)}/restart-terminal`, { confirm: true, permissionMode: 'bypassPermissions' });
