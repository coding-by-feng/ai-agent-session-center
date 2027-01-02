/**
 * @module makeGlobalCentral
 * The client half of "Make Global Central" in the terminal's More menu (Jan 2 2027): the session is relaunched on its
 * own card as a Global central, resuming the same conversation. The work and every check are the server's, POST
 * /api/sessions/:id/make-global-central (server/mcp/promote.ts). Import-free of React and the stores, like restartSession.
 */
import type { Session } from '@/types';
import { detectAgentKind } from '@/lib/cliDetect';
import { canUseAutomation } from '@/lib/sessionHookLevel';
import { restartNeedsConfirm } from '@/lib/restartSession';

/** The agents that can be a central (server/mcp/centralLaunch.ts `centralCliOf`). */
const CENTRAL_AGENTS: ReadonlySet<string> = new Set(['claude', 'codex', 'opencode']);

/** Worth offering? What only the server can tell (its conversation is saved, a fork has its own) is answered there. */
export function canMakeGlobalCentral(session: Session): boolean {
  return session.source === 'ssh' && !!session.terminalId && !session.central && !session.isFloating
    && canUseAutomation(session) && CENTRAL_AGENTS.has(detectAgentKind(session) ?? '');
}

/** Always asked: it widens what the session can reach, and restarts it. */
export function makeGlobalCentralMessage(label: string, session: Pick<Session, 'status' | 'remoteVisible'> | undefined): string {
  return `Make "${label}" a Global central?\n\n`
    + 'It will be able to read and steer every session on this Mac.\n\n'
    + 'It restarts in a new terminal and goes on with the same conversation.'
    + (restartNeedsConfirm(session?.status) ? ' It is running right now: the current turn is stopped.' : '')
    + (session?.remoteVisible ? '\n\nIt stops being shared with your other devices. You can share it again afterwards.' : '');
}

export type MakeGlobalCentralResult = { ok: true; name: string | null } | { ok: false; error: string };

interface Reply {
  ok?: boolean;
  error?: string;
  central?: { name?: string };
}

/** Never throws: a failure comes back as `{ ok: false }`, in the server's words when it gave any. */
export async function requestMakeGlobalCentral(sessionId: string): Promise<MakeGlobalCentralResult> {
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/make-global-central`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    const body: Reply | null = await res.json().catch(() => null);
    if (!res.ok || body?.ok === false) {
      return { ok: false, error: body?.error || `Could not make it a Global central (HTTP ${res.status})` };
    }
    return { ok: true, name: body?.central?.name ?? null };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not make it a Global central' };
  }
}
