// pushNotifier.ts — turn session updates into phone notifications (AASC-16, Mac side).
//
// Listens to every session_update broadcast (wsManager.onBroadcast), applies
// pushRules, waits out the settle time, then re-reads the LIVE session: the rule
// decided whether to schedule, the live state decides whether to send.
//
// Sent only for sessions shared to remote devices — a notification must never
// reveal a hidden session (the seventh leak path next to the list, snapshot,
// broadcasts, /sessions/:id, TERMINAL_SUBSCRIBE and /db). Never carries prompt or
// response text or a command line: title and tool name only.
//
// The sink (the AASC backend's POST /v1/push/notify, through the cloud
// connector) is resolved per send; with no backend connected nothing is sent.

import { randomUUID } from 'crypto';
import type { Session } from '../../src/types/session.js';
import { sessionDisplayTitle } from '../../src/lib/sessionDisplayTitle.js';
import {
  decidePush, settleMs, cooldownMs, stillApplies, ttlSeconds,
  type PushKind, type PushView,
} from './pushRules.js';
import {
  createWarnGate, pushStatusFromError, pushStatusFromResult, type PushDelivery, type PushStatus,
} from './pushStatus.js';

export interface PushMessage {
  mutationId: string;
  kind: PushKind;
  sessionRef: string;
  title: string;
  toolName?: string;
  collapseKey: string;
  ttlSeconds: number;
}

export interface PushSink {
  /** The backend's delivery counts when it reports them (the cloud sink does; test sinks may not). */
  notify(message: PushMessage): Promise<PushDelivery | void>;
}

/** A refused push is logged once an hour per message, not once a push (Dec 24 2026). */
const WARN_INTERVAL_MS = 60 * 60_000;

export interface PushNotifierDeps {
  getSession(sessionId: string): Session | null | undefined;
  /** Visibility rule for remote devices (canSeeSession(false, …)). */
  canNotify(session: Session): boolean;
  /**
   * Does the session's alert level push (src/lib/attention.ts, from the level table; Nov 25 2026)? Asked on the live
   * session at send time. Without it, a muted session never pushes, as before levels.
   */
  pushAllowed?(session: Session): boolean;
  /** The backend sink, or null when no backend is connected. */
  sink(): PushSink | null;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onError?: (message: string) => void;
}

export const TITLE_MAX = 80;
export const TOOL_MAX = 40;
export const SESSION_REF = /^[A-Za-z0-9_-]{1,64}$/;

function viewOf(session: Session): PushView {
  return {
    status: session.status,
    approvalSource: session.approvalSource ?? null,
    hasInterruption: Boolean(session.interruption),
  };
}

export function cleanText(raw: string, max: number): string {
  return raw.replace(/[\x00-\x1F\x7F-\x9F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** The message for a session, or null when it can't be expressed safely. */
export function buildPushMessage(kind: PushKind, session: Session, mutationId: string): PushMessage | null {
  if (!SESSION_REF.test(session.sessionId)) return null;
  const message: PushMessage = {
    mutationId,
    kind,
    sessionRef: session.sessionId,
    title: cleanText(sessionDisplayTitle(session), TITLE_MAX) || 'Session',
    collapseKey: session.sessionId.slice(0, 64),
    ttlSeconds: ttlSeconds(kind),
  };
  // The tool NAME only (never pendingToolDetail: a command line can hold secrets).
  if ((kind === 'approval' || kind === 'input') && session.pendingTool) {
    const tool = cleanText(session.pendingTool, TOOL_MAX).replace(/[^A-Za-z0-9_.:-]/g, '');
    if (tool) message.toolName = tool;
  }
  return message;
}

export function createPushNotifier(deps: PushNotifierDeps) {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const lastSeen = new Map<string, PushView>();
  const pending = new Map<string, unknown>();
  const lastSent = new Map<string, number>();
  // What became of the last push, for the Mac's "Phone notifications" line (pushStatus.ts). Kind and time only.
  let lastStatus: PushStatus | null = null;
  // Each attempt's number: a slow answer to an older push never overwrites a newer outcome (a disconnect included).
  let attempt = 0;
  const record = (n: number, status: PushStatus | null) => {
    if (status && n === attempt) lastStatus = status;
  };
  const warnGate = createWarnGate(WARN_INTERVAL_MS, now);
  const warn = (message: string) => {
    if (warnGate(message)) deps.onError?.(message);
  };

  /** Send one message and keep what became of it. */
  function deliver(sink: PushSink, message: PushMessage, label: string): void {
    const n = ++attempt;
    const startedAt = now();
    sink.notify(message).then(
      (result) => record(n, pushStatusFromResult(result, message.kind, startedAt)),
      (err: unknown) => {
        const status = pushStatusFromError(err, message.kind, startedAt);
        record(n, status);
        // A collapsed or rate-limited push isn't a fault: no log line. Never the title or session content in one.
        if (status) warn(`push ${label} failed: ${err instanceof Error ? err.message : String(err)}`);
      },
    );
  }

  function fire(sessionId: string, kind: PushKind): void {
    const key = `${sessionId}:${kind}`;
    pending.delete(key);
    const live = deps.getSession(sessionId);
    if (!live) return;
    if (!stillApplies(kind, viewOf(live))) return;
    if (!(deps.pushAllowed ? deps.pushAllowed(live) : !live.muted)) return;
    if (!deps.canNotify(live)) return;
    // A turn whose answer asks for "proceed" (the amber P) is waiting on the user, not just finished. Decided on the
    // live session, so a proceed read off the transcript after the Stop (150 / 600 ms retries) still counts.
    const sendAs: PushKind = kind === 'finished' && live.pendingProceedAt ? 'input' : kind;
    const sentKey = `${sessionId}:${sendAs}`;
    const sentAt = lastSent.get(sentKey);
    if (sentAt !== undefined && now() - sentAt < cooldownMs(sendAs)) return;
    const sink = deps.sink();
    if (!sink) {
      // Due a push with no AASC Cloud connection: say so on the Mac instead of nothing.
      record(++attempt, { state: 'not_connected', at: now(), kind: sendAs });
      return;
    }
    const message = buildPushMessage(sendAs, sendAs === kind ? live : { ...live, pendingTool: null }, randomUUID());
    if (!message) return;
    lastSent.set(sentKey, now());
    deliver(sink, message, sendAs);
  }

  return {
    /** Feed every broadcast; only session_update messages with a session matter. */
    onBroadcast(data: { type: string; session?: unknown }): void {
      if (data.type !== 'session_update' || !data.session) return;
      const session = data.session as Session;
      if (!session.sessionId) return;
      const prev = lastSeen.get(session.sessionId);
      const next = viewOf(session);
      lastSeen.set(session.sessionId, next);
      if (session.status === 'ended') {
        lastSeen.delete(session.sessionId);
        return;
      }
      const kind = decidePush(prev, next);
      if (!kind) return;
      const key = `${session.sessionId}:${kind}`;
      if (pending.has(key)) return; // one pending notification per session and kind
      const delay = settleMs(kind, next);
      if (delay === 0) {
        fire(session.sessionId, kind);
        return;
      }
      pending.set(key, setTimer(() => fire(session.sessionId, kind), delay));
    },

    /**
     * An alert a central raised about this session (MCP alert_raise, Nov 26 2026), whose level pushes: the caller
     * decided that from the alert's level under the session's own (src/lib/raisedAlerts.ts). Sent at once as `input`
     * (a kind the installed phone app already shows: it needs you), with the session's title only, never the alert's
     * text, and only for a session shared with the phone. One a minute per session.
     */
    notifyAlert(sessionId: string): void {
      const live = deps.getSession(sessionId);
      if (!live || live.status === 'ended' || !deps.canNotify(live)) return;
      const sentKey = `${live.sessionId}:alert`;
      const sentAt = lastSent.get(sentKey);
      if (sentAt !== undefined && now() - sentAt < cooldownMs('input')) return;
      const sink = deps.sink();
      if (!sink) {
        record(++attempt, { state: 'not_connected', at: now(), kind: 'input' });
        return;
      }
      const message = buildPushMessage('input', { ...live, pendingTool: null }, randomUUID());
      if (!message) return;
      lastSent.set(sentKey, now());
      deliver(sink, message, 'alert');
    },

    /** What became of the last push this Mac tried, or null before the first (GET /api/mobile/devices). */
    status(): PushStatus | null {
      return lastStatus;
    },

    pendingCount(): number {
      return pending.size;
    },

    dispose(): void {
      for (const handle of pending.values()) clearTimer(handle);
      pending.clear();
      lastSeen.clear();
    },
  };
}

export type PushNotifier = ReturnType<typeof createPushNotifier>;
