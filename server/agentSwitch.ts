/**
 * agentSwitch — move a card from one agent CLI to another (Dec 11 2026): Claude Code ⇄ Codex ⇄ OpenCode ⇄ Antigravity.
 *
 * No CLI can resume another's conversation, so a switch is a Restart (sessionRestart.ts: fresh PTY, same card) with a
 * different launch line, plus a handoff file (agentHandoff.ts) the new agent is told to read in its first prompt. The
 * agent the card leaves is remembered in `agentHistory`: switching back resumes that agent's own conversation.
 *
 * The client sends the handoff prompt (POST /api/sessions/:id/prompt), which waits while the card is CONNECTING.
 */
import { reconstructPermissionFlags } from './config.js';
import { join } from 'node:path';
import type { AgentHistoryEntry, Session } from '../src/types/session.js';
import { AGENT_KINDS, agentKindInfo, agentKindOfCommand, type AgentKind } from '../src/lib/agentKinds.js';
import { buildHandoff, handoffPrompt, writeHandoff } from './agentHandoff.js';

/** Earlier agents kept per card, newest kept. */
export const AGENT_HISTORY_MAX = 8;

/** Statuses where a switch would cut off a turn, a tool call or an unanswered question. */
const BUSY: ReadonlySet<string> = new Set(['prompting', 'working', 'approval', 'input']);

export type SwitchRefusal = { ok: false; status: 400 | 404 | 409; error: string };

export interface SwitchPlan {
  ok: true;
  from: AgentKind;
  to: AgentKind;
  /** The line typed into the new terminal. */
  line: string;
  /** The card's stored launch line from now on (no `||` fallback). */
  startupCommand: string;
  /** True when the target's own earlier conversation is resumed. */
  resumed: boolean;
  agentHistory: AgentHistoryEntry[];
}

export type LineBuilder = (session: Pick<Session, 'startupCommand' | 'title' | 'projectPath'> & {
  model?: string; effortLevel?: string; permissionMode?: string | null; transcriptPath?: string | null;
}, sessionId: string) => string;

/** The agent a card runs now: from its launch line, else its hooks' CLI. */
export function currentAgentOf(session: Pick<Session, 'startupCommand' | 'cliSource'>): AgentKind | undefined {
  const byCommand = agentKindOfCommand(session.startupCommand);
  if (byCommand) return byCommand;
  return AGENT_KINDS.find((a) => a.hookSource === session.cliSource)?.id;
}

function isRemote(session: Session): boolean {
  const host = session.sshConfig?.host;
  return !!host && host !== 'localhost' && host !== '127.0.0.1';
}

/** Why this card can't switch now, or null. Pure. */
export function switchRefusal(session: Session, to: string, enabledClis: readonly string[]): SwitchRefusal | null {
  if (!AGENT_KINDS.some((a) => a.id === to)) return { ok: false, status: 400, error: 'Unknown agent' };
  const from = currentAgentOf(session);
  if (!from) return { ok: false, status: 409, error: 'This session’s agent isn’t known, so it can’t be switched' };
  if (from === to) return { ok: false, status: 409, error: `This session already runs ${agentKindInfo(from).label}` };
  if (session.status === 'ended') return { ok: false, status: 409, error: 'This session has ended: resume it first' };
  if (BUSY.has(session.status)) return { ok: false, status: 409, error: 'This session is busy: stop it or let it finish first' };
  if (session.central) return { ok: false, status: 409, error: 'A central session can’t switch agent' };
  if (session.isFork || session.isFloating) return { ok: false, status: 409, error: 'A forked or floating session can’t switch agent' };
  if (isRemote(session)) return { ok: false, status: 409, error: 'Switching agent works for sessions on this computer only' };
  // Codex turns its own hooks on at launch (cliHooksOnLaunch.ts); the others must be on already.
  if (to !== 'codex' && !enabledClis.includes(to)) {
    return { ok: false, status: 409, error: `${agentKindInfo(to as AgentKind).label} is turned off in Settings → Agents` };
  }
  return null;
}

/** The launch line, stored command and history for a switch. Pure, given the resume line builder. */
export function planSwitch(session: Session, to: AgentKind, resumableId: string, buildLine: LineBuilder, now = Date.now()): SwitchPlan {
  const from = currentAgentOf(session) as AgentKind;
  const history = session.agentHistory ?? [];
  const stored = session.startupCommand || agentKindInfo(from).command;
  // Back to this agent, it comes in the run mode it was left in, not the one it was started with.
  const leftCommand = from === 'claude' ? reconstructPermissionFlags(stored, session.permissionMode) : stored;
  const left: AgentHistoryEntry = { kind: from, sessionId: resumableId, command: leftCommand, at: now };
  const remembered = [...history].reverse().find((h) => h.kind === to);
  const base = { title: session.title, projectPath: session.projectPath, permissionMode: null, transcriptPath: null };
  const startupCommand = remembered?.command || agentKindInfo(to).command;
  // A fresh start: 'fresh' is no session id any CLI issues, so every builder leaves resume out.
  const line = buildLine({ ...base, startupCommand }, remembered?.sessionId ?? 'fresh');
  const freshLine = buildLine({ ...base, startupCommand }, 'fresh');
  const agentHistory = [...history.filter((h) => h !== remembered), left].slice(-AGENT_HISTORY_MAX);
  return { ok: true, from, to, line, startupCommand: freshLine, resumed: !!remembered, agentHistory };
}

/** Writes the handoff for the new agent and answers its first prompt. */
export function prepareHandoff(session: Session, plan: SwitchPlan, dataDir: string, at = new Date()): { path: string; prompt: string } {
  const fromLabel = agentKindInfo(plan.from).label;
  const text = buildHandoff(session, fromLabel, agentKindInfo(plan.to).label, at);
  const path = writeHandoff(join(dataDir, 'handoffs'), session.sessionId, text, at.getTime());
  return { path, prompt: handoffPrompt(fromLabel, path) };
}
