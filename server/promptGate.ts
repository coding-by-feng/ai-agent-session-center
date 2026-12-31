// promptGate.ts — may a prompt be typed into this session now, and for how long (Dec 24 2026)?
//
// Both ways in ask it: a prompt sent now (promptRouter.ts: the phone, the Formatted view, `aasc send`, a central) and
// an item of the queue (queueItemRouter.ts). One set of checks, so the two can't drift apart; promptRouter.ts tells why
// each of them is there.

import type { Request, Response } from 'express';
import { agentPlace } from './agentPlace.js';
import { SESSION_STATUS } from './constants.js';
import { terminalHeard } from './heardTerminals.js';
import { centralEscBook, isEscHeld } from './mcp/escHold.js';
import { NOT_STARTED_ERROR, NOT_STARTED_HINT } from './mcp/ledgerReroute.js';
import { HUMAN_ACTIVE_MS, MCP_CLIENT_PREFIX } from './mcp/policy.js';
import type { PromptMode, PromptRequest, PromptSubmitter } from './promptSubmit.js';

/** What the gate reads of a session. */
export interface PromptGateSession {
  sessionId: string;
  terminalId?: string | null;
  status: string;
  /** The person marked it hands-off: a central's prompt stops. */
  handsOff?: boolean;
  /** The person stopped its turn with Esc (sessionStore): a central's prompt stops until they prompt it again. */
  userCancelledAt?: number | null;
  /** `false`: startup timed out before a hook confirmed readiness; prompts are refused until Terminal recovery. */
  startHeard?: boolean;
  /** How the card relaunches (RECONNECT): an SSH card, or one whose launch line AASC captured. */
  source?: string;
  startupCommand?: string | null;
}

/** Why a central's send was stopped by its rails: the session went hands-off, or a person took it. */
export type PromptStopReason = 'hands-off' | 'person';

export interface PromptGateDeps {
  /** Did the request come from this Mac (requestLocality)? */
  isLocal(req: Request): boolean;
  /** Is the caller a paired phone? Absent: every remote caller counts as one. */
  isPhone?(req: Request): boolean;
  /**
   * For a remote caller, taken when its prompt is accepted: may that caller still
   * reach the session (still shared with remote devices, its sign-in not revoked,
   * signed out or expired)? Checked before every keystroke of the send.
   */
  remoteAccess(req: Request): (sessionId: string) => boolean;
  /**
   * Is the session still shared with other devices? For a person at a paired computer's window (`peer:`, peer
   * control, Dec 19 2026): the call comes over loopback, so it is "this Mac" here, but the peer may type only into a
   * session that stays shared for the whole send. Absent: not checked.
   */
  stillShared?(sessionId: string, clientId: string): boolean;
  /** The device the request speaks for (bound to its sign-in), or '' for none. */
  clientIdOf(req: Request): string;
  getSession(sessionId: string): PromptGateSession | null;
  terminalExists(terminalId: string): boolean;
  /** The terminal's foreground program (node-pty's process name), or null when unknown. */
  foregroundProcess(terminalId: string): string | null;
  /** Take or refresh the session's control baton for this device; false while another device holds it. */
  noteControlActivity(sessionId: string, clientId: string): boolean;
  /** May this device drive the session now? Never claims. */
  canControl(sessionId: string, clientId: string): boolean;
  /** Who holds the session's baton, for a refusal to name (and, for a central's send, how recently they drove it). */
  controller(sessionId: string): { label: string; online: boolean; clientId?: string; lastActivityAt?: number; lastInputAt?: number } | null;
  submitter: Pick<PromptSubmitter, 'hasRoom'>;
  /** When a central last pressed Esc in the session or its terminal; the server's book of central Escs by default. */
  centralEscAt?(sessionId: string, terminalId: string | null): number | null;
  /** Has AASC heard a hook from the CLI in this terminal (Ruling P4-50)? The server's heard set by default. */
  terminalHeard?(terminalId: string): boolean;
  now?(): number;
}

export interface Refusal {
  status: number;
  code: string;
  error: string;
  /** More fields for the answer. */
  more?: Record<string, unknown>;
}

export function sendRefusal(res: Response, { status, code, error, more }: Refusal): void {
  res.status(status).json({ success: false, error, code, ...more });
}

/** Statuses where the CLI shows a dialog: typed text would answer it. */
const DIALOG_STATUSES: ReadonlySet<string> = new Set([SESSION_STATUS.APPROVAL, SESSION_STATUS.INPUT]);
/** Statuses where typed text reaches the input box (a busy CLI queues it). */
export const SENDABLE_STATUSES: ReadonlySet<string> = new Set([
  SESSION_STATUS.WAITING, SESSION_STATUS.IDLE, SESSION_STATUS.PROMPTING, SESSION_STATUS.WORKING,
]);

/** What the sender must keep to while it types for this caller. */
export type SendRails = Pick<PromptRequest, 'mayDrive' | 'behind'>;

export interface PromptGate {
  isCentral(req: Request): boolean;
  heard(terminalId: string): boolean;
  /** Why the session's terminal can't take a prompt now, or null. `released`: the person said its agent is ready. */
  refusal(req: Request, session: PromptGateSession, how: { mode: PromptMode; released?: boolean }): Refusal | null;
  /** Take the control baton for a remote caller. Last of the checks: a refused request must not take it. */
  claim(req: Request, session: PromptGateSession): Refusal | null;
  /** Checked before every keystroke of the send, long after the request was answered. `stoppedBy`: which rail stopped a central. */
  railsFor(req: Request): SendRails & { stoppedBy(): PromptStopReason | null };
}

export function createPromptGate(deps: PromptGateDeps): PromptGate {
  const now = deps.now ?? Date.now;
  const heard = deps.terminalHeard ?? terminalHeard;
  const centralEscAt = deps.centralEscAt ?? ((sessionId, terminalId) => centralEscBook.at(sessionId, terminalId));
  const isCentral = (req: Request): boolean => deps.clientIdOf(req).startsWith(MCP_CLIENT_PREFIX);

  function refusal(req: Request, session: PromptGateSession, how: { mode: PromptMode; released?: boolean }): Refusal | null {
    if (session.status === SESSION_STATUS.CONNECTING) {
      return { status: 409, code: 'agent_not_ready', error: 'The agent is still starting; try again in a moment' };
    }
    const fromCentral = isCentral(req);
    // Its CLI may be showing a question that fires no hook (its folder-trust prompt), where a central's text would
    // answer it. Every mode: an interrupt's Esc would answer it too. Positive (Ruling P4-50): the terminal must have
    // been heard, whatever the card's command. A person can recover through the terminal; below, a person's prompt is
    // refused too for a startup explicitly marked unconfirmed, while a central keeps the stronger heard-terminal rule.
    const unheard = session.startHeard === false || (!!session.terminalId && !heard(session.terminalId));
    if (unheard && fromCentral) {
      return { status: 409, code: 'not_started', error: `${NOT_STARTED_ERROR} ${NOT_STARTED_HINT}`, more: { hint: NOT_STARTED_HINT } };
    }
    const terminalId = session.terminalId ?? null;
    const place = terminalId && session.status !== SESSION_STATUS.ENDED && deps.terminalExists(terminalId)
      ? agentPlace(deps.foregroundProcess(terminalId))
      : 'none';
    if (!terminalId || place === 'none' || (place === 'behind' && fromCentral)) {
      return { status: 409, code: 'AGENT_NOT_RUNNING', error: 'The agent is not running in this session’s terminal' };
    }
    if (session.startHeard === false && !how.released) {
      return { status: 409, code: 'agent_not_ready', error: 'Agent startup was not confirmed. Open Terminal to recover the session' };
    }
    if (DIALOG_STATUSES.has(session.status)) {
      if (how.mode === 'now') {
        return { status: 409, code: 'awaiting_answer', error: 'The agent is waiting for an answer; answer it or interrupt' };
      }
    } else if (!SENDABLE_STATUSES.has(session.status)) {
      return { status: 409, code: 'agent_not_ready', error: 'The agent can’t take a prompt right now' };
    }
    if (!deps.submitter.hasRoom(terminalId)) {
      return { status: 409, code: 'busy', error: 'Another prompt is already waiting to be typed here; try again in a moment' };
    }
    return null;
  }

  function claim(req: Request, session: PromptGateSession): Refusal | null {
    if (deps.isLocal(req)) return null;
    const clientId = deps.clientIdOf(req);
    if (clientId && deps.noteControlActivity(session.sessionId, clientId)) return null;
    const holder = deps.controller(session.sessionId);
    return {
      status: 423,
      code: 'control_held',
      error: 'This device was not recognised. Reload it and try again.',
      more: { driver: holder ? { label: holder.label, online: holder.online } : null },
    };
  }

  /**
   * Did a person (not a central) give the session input less than HUMAN_ACTIVE_MS ago? Input only (`lastInputAt`), as
   * the policy's rule: a resize, a focus report or the terminal's own replies are not a person driving it.
   */
  const personActive = (sessionId: string): boolean => {
    const holder = deps.controller(sessionId);
    return typeof holder?.clientId === 'string' && !holder.clientId.startsWith(MCP_CLIENT_PREFIX)
      && typeof holder.lastInputAt === 'number' && now() - holder.lastInputAt < HUMAN_ACTIVE_MS;
  };

  /** A central's rails: false once the session is hands-off, a person drove it, or the person stopped it with Esc. */
  function centralRails(): SendRails & { stoppedBy(): PromptStopReason | null } {
    let reason: PromptStopReason | null = null;
    const mayDrive = (sessionId: string): boolean => {
      const s = deps.getSession(sessionId);
      if (s?.handsOff === true) reason = 'hands-off';
      else if (personActive(sessionId)) reason = 'person';
      else if (s && isEscHeld(s.userCancelledAt, centralEscAt(s.sessionId, s.terminalId ?? null))) reason = 'person';
      else return true;
      return false;
    };
    return { mayDrive, stoppedBy: () => reason };
  }

  function railsFor(req: Request): SendRails & { stoppedBy(): PromptStopReason | null } {
    const stoppedBy = (): null => null;
    const clientId = deps.clientIdOf(req);
    if (!deps.isLocal(req)) {
      const reachable = deps.remoteAccess(req);
      return {
        mayDrive: (sessionId) => deps.canControl(sessionId, clientId) && reachable(sessionId),
        behind: deps.isPhone?.(req) === false ? 'likely' : 'seen',
        stoppedBy,
      };
    }
    if (clientId.startsWith(MCP_CLIENT_PREFIX)) return centralRails();
    const { stillShared } = deps;
    if (clientId.startsWith('peer:')) return { ...(stillShared ? { mayDrive: (id: string) => stillShared(id, clientId) } : {}), behind: 'seen', stoppedBy };
    return { behind: 'likely', stoppedBy };
  }

  return { isCentral, heard, refusal, claim, railsFor };
}
