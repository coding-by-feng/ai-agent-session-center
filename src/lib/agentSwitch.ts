/**
 * @module agentSwitch
 * The client half of Switch agent (Dec 11 2026, server/agentSwitch.ts): ask the Mac to restart this card on another
 * agent CLI, then send the new agent its one-line handoff prompt. The prompt route waits while the card is
 * CONNECTING, so it is posted straight away. Import-free of React and the stores, like restartSession.
 */
import { AGENT_KINDS, agentKindOfCommand, type AgentKind } from '@/lib/agentKinds';

export type SwitchResult =
  | { ok: true; resumed: boolean; promptSent: boolean }
  | { ok: false; error: string };

/** Statuses a switch would cut off (the server refuses them too). */
const BUSY: ReadonlySet<string> = new Set(['prompting', 'working', 'approval', 'input']);

/** The agent a card runs now, as the server reads it. */
export function currentAgent(session: { startupCommand?: string; cliSource?: string } | undefined): AgentKind | undefined {
  if (!session) return undefined;
  return agentKindOfCommand(session.startupCommand) ?? AGENT_KINDS.find((a) => a.hookSource === session.cliSource)?.id;
}

/** Why `to` can't be picked now, or null. Codex turns its own hooks on at launch; the others must be on. */
export function switchBlockedReason(status: string | undefined, to: AgentKind, enabledClis: readonly string[] | null): string | null {
  if (status && BUSY.has(status)) return 'Busy: stop it or let it finish first';
  if (to !== 'codex' && enabledClis && !enabledClis.includes(to)) return 'Turned off in Settings';
  return null;
}

/**
 * Why this session can't switch at all, whatever the target, or null (the phone's Switch agent row, Dec 15 2026). The
 * same rules as the server's `switchRefusal` (server/agentSwitch.ts), which still decides.
 */
export function sessionSwitchBlocker(session: {
  status?: string; startupCommand?: string; cliSource?: string; central?: unknown; isFork?: boolean; isFloating?: boolean;
  sshConfig?: { host?: string } | null;
} | undefined): string | null {
  if (!session || !currentAgent(session)) return 'This session’s agent isn’t known.';
  if (session.status === 'ended') return 'It has ended: resume it first.';
  if (session.central) return 'A central session can’t switch agent.';
  if (session.isFork || session.isFloating) return 'A forked or floating session can’t switch agent.';
  const host = session.sshConfig?.host;
  if (host && host !== 'localhost' && host !== '127.0.0.1') return 'Only sessions on the Mac itself can switch.';
  return null;
}

/** The question asked before switching. */
export function switchConfirmMessage(label: string, fromLabel: string, toLabel: string): string {
  return `Switch "${label}" from ${fromLabel} to ${toLabel}?\n\n${fromLabel} stops, and ${toLabel} starts in this card. `
    + `It gets a handoff of the conversation so far; switching back resumes ${fromLabel}'s own conversation.`;
}

interface SwitchReply { ok?: boolean; error?: string; prompt?: string; resumed?: boolean }

/** Switch, then send the handoff prompt. Never throws. */
export async function requestAgentSwitch(sessionId: string, to: AgentKind): Promise<SwitchResult> {
  let reply: SwitchReply;
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/switch-agent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to }),
    });
    reply = (await res.json().catch(() => ({}))) as SwitchReply;
    if (!res.ok || !reply.ok) return { ok: false, error: reply.error || `Couldn’t switch the agent (${res.status})` };
  } catch {
    return { ok: false, error: 'Couldn’t reach this computer’s AASC to switch the agent' };
  }
  if (!reply.prompt) return { ok: true, resumed: !!reply.resumed, promptSent: false };
  // Loaded on use: lib/chat is phone-only and must stay out of the desktop entry chunk (phoneChunkBoundary.test.ts).
  const text = reply.prompt;
  const sent = await import('@/lib/chat/promptApi')
    .then(({ sendPrompt }) => sendPrompt(sessionId, { text, mode: 'now' }))
    .catch(() => null);
  return { ok: true, resumed: !!reply.resumed, promptSent: !!sent && sent.ok };
}
