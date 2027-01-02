import { create } from 'zustand';
import type { Session } from '@/types';
import { isAiPopupEnabled } from '@/lib/aiPopup';
import { isListedSession } from '@/lib/sessionSort';
import { nextPinOrder, planPinnedOrder } from '@/lib/pinOrder';
import { legacyFlags, levelAfterAlert, levelAfterMute, ownAlertLevel, type AlertLevel } from '@/lib/attention';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { sessionAlertOf } from '@/lib/sessionAlertLevel';
import { showToast } from '@/components/ui/ToastContainer';

/** The answer to an Automation (lite hooks) change: see `setHookLevel`. */
export type HookLevelResult =
  | { ok: true; appliesOnRestart: boolean }
  | { ok: false; error: string };

/** How many sessions `recentSelectedIds` remembers. */
const RECENT_SELECTED_MAX = 20;

interface SessionState {
  sessions: Map<string, Session>;
  selectedSessionId: string | null;
  previousSessionId: string | null;
  /**
   * The session most recently opened in the panel. Unlike selectedSessionId it
   * survives deselectSession(), which every nav tab but LIVE calls; the LIVE
   * tab reopens it (src/lib/liveSession.ts). Follows re-keys; cleared when
   * the session is removed.
   */
  lastSelectedSessionId: string | null;
  /**
   * The sessions opened in the panel, newest first, each once (capped at 20,
   * in memory only). What a kill from the panel steps back through
   * (`leaveSession`); one `previousSessionId` slot would point at the session
   * just killed. Follows re-keys; drops removed sessions.
   */
  recentSelectedIds: string[];

  addSession: (session: Session) => void;
  removeSession: (sessionId: string) => void;
  updateSession: (session: Session) => void;
  selectSession: (sessionId: string) => void;
  deselectSession: () => void;
  /**
   * The open session is going away (killed from its panel): open the one
   * opened before it that is still listed, and return its id; with none left,
   * deselect and return null. `previousSessionId` then names the one before
   * that, never `goneId`.
   */
  leaveSession: (goneId: string) => string | null;
  setSessions: (sessions: Map<string, Session>) => void;
  togglePin: (sessionId: string) => void;
  /**
   * The PINNED frame's cards top to bottom after a drag (Nov 18 2026): renumbers `pinOrder` at
   * once, then `PUT /api/pinned-order`; a refusal puts the old places back.
   */
  setPinnedOrder: (sessionIds: readonly string[]) => void;
  toggleMute: (sessionId: string) => void;
  toggleAlert: (sessionId: string) => void;
  /**
   * Set a session's own alert level, or with null let it follow its room and the default (lib/attention.ts, Nov 25
   * 2026). Optimistic, then `PUT /api/sessions/:id/alert-level`; the server's `session_update` settles it.
   */
  setAlertLevel: (sessionId: string, level: AlertLevel | null) => void;
  /** Let the session's card shake and glow as its level says, or keep it still. */
  setCardEffect: (sessionId: string, on: boolean) => void;
  /**
   * Set Alert to `alerted` on several sessions at once (the room frame header's Alert, `roomAlert.ts`). Optimistic, one
   * store update, then the same `PUT /api/sessions/:id/alerted` per session as `toggleAlert`.
   */
  setAlertedMany: (sessionIds: readonly string[], alerted: boolean) => void;
  toggleRemoteVisible: (sessionId: string) => void;
  toggleAiPopup: (sessionId: string) => void;
  /**
   * Mark the session Automation (lite hooks) or clear it. Optimistic; the old value comes back when the server
   * refuses. Resolves with the server's answer: `appliesOnRestart` when the agent running now keeps its old level.
   */
  setHookLevel: (sessionId: string, lite: boolean) => Promise<HookLevelResult>;
  setSessionTitle: (sessionId: string, title: string) => void;
  /** Set the inline progress remark. Empty string clears it. */
  setSessionRemark: (sessionId: string, remark: string) => void;
}

/**
 * The session with its own alert level (null: none) and the older switches as its mirror, as the server writes it
 * (server/sessionStore.ts `applyAlertLevel`): a key that is off is absent, not false.
 */
function withAlertLevel(session: Session, level: AlertLevel | null): Session {
  const next: Session = { ...session };
  delete next.alertLevel;
  delete next.muted;
  delete next.alerted;
  const flags = legacyFlags(level);
  if (level) next.alertLevel = level;
  if (flags.muted) next.muted = true;
  if (flags.alerted) next.alerted = true;
  return next;
}

export const useSessionStore = create<SessionState>((set, get) => ({
  sessions: new Map(),
  selectedSessionId: null,
  previousSessionId: null,
  lastSelectedSessionId: null,
  recentSelectedIds: [],

  addSession: (session) =>
    set((state) => {
      const next = new Map(state.sessions);
      next.set(session.sessionId, session);
      return { sessions: next };
    }),

  removeSession: (sessionId) =>
    set((state) => {
      const next = new Map(state.sessions);
      next.delete(sessionId);
      const selectedSessionId =
        state.selectedSessionId === sessionId ? null : state.selectedSessionId;
      const lastSelectedSessionId =
        state.lastSelectedSessionId === sessionId ? null : state.lastSelectedSessionId;
      const recentSelectedIds = state.recentSelectedIds.includes(sessionId)
        ? state.recentSelectedIds.filter((id) => id !== sessionId)
        : state.recentSelectedIds;
      return { sessions: next, selectedSessionId, lastSelectedSessionId, recentSelectedIds };
    }),

  updateSession: (session) =>
    set((state) => {
      const next = new Map(state.sessions);

      // Fix 6: when a session has replacesId, remove the old entry
      if (session.replacesId) {
        next.delete(session.replacesId);
      }

      next.set(session.sessionId, session);

      // If selected session was replaced, follow the new ID
      let selectedSessionId = state.selectedSessionId;
      if (session.replacesId && state.selectedSessionId === session.replacesId) {
        selectedSessionId = session.sessionId;
      }
      let lastSelectedSessionId = state.lastSelectedSessionId;
      if (session.replacesId && state.lastSelectedSessionId === session.replacesId) {
        lastSelectedSessionId = session.sessionId;
      }
      let recentSelectedIds = state.recentSelectedIds;
      if (session.replacesId && recentSelectedIds.includes(session.replacesId)) {
        const renamed = recentSelectedIds.map((id) => (id === session.replacesId ? session.sessionId : id));
        recentSelectedIds = renamed.filter((id, i) => renamed.indexOf(id) === i);
      }

      return { sessions: next, selectedSessionId, lastSelectedSessionId, recentSelectedIds };
    }),

  selectSession: (sessionId) => set((state) => ({
    previousSessionId: state.selectedSessionId,
    selectedSessionId: sessionId,
    lastSelectedSessionId: sessionId,
    recentSelectedIds: [sessionId, ...state.recentSelectedIds.filter((id) => id !== sessionId)]
      .slice(0, RECENT_SELECTED_MAX),
  })),

  deselectSession: () => set({ selectedSessionId: null }),

  leaveSession: (goneId) => {
    const { sessions, recentSelectedIds } = get();
    const kept = recentSelectedIds.filter((id) => id !== goneId);
    const [nextId = null, afterId = null] = kept.filter((id) => {
      const s = sessions.get(id);
      return s !== undefined && isListedSession(s);
    });
    if (nextId === null) {
      set({ selectedSessionId: null, previousSessionId: null, recentSelectedIds: kept });
      return null;
    }
    set({
      selectedSessionId: nextId,
      previousSessionId: afterId,
      lastSelectedSessionId: nextId,
      recentSelectedIds: [nextId, ...kept.filter((id) => id !== nextId)],
    });
    return nextId;
  },

  setSessions: (sessions) => set({ sessions }),

  togglePin: (sessionId) =>
    set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      const pinned = !session.pinned;
      const next = new Map(state.sessions);
      // A new pin goes to the end of PINNED, unpinning gives up the place; the server does the
      // same (sessionStore.setSessionPinned), so the next update agrees.
      next.set(sessionId, {
        ...session,
        pinned,
        pinOrder: pinned ? nextPinOrder(state.sessions.values()) : undefined,
      });
      // Persist to server. A refusal (a session not shared with this device) puts
      // the old value back instead of showing a pin the Mac never made. The phone
      // pins through useSessionActions.setPinned, which also says why (Nov 2 2026).
      putOrUndo(`/api/sessions/${encodeURIComponent(sessionId)}/pinned`, { pinned }, [[session, next.get(sessionId)!]]);
      return { sessions: next };
    }),

  setPinnedOrder: (sessionIds) =>
    set((state) => {
      const pinned = [...state.sessions.values()].filter((s) => s.pinned && s.status !== 'ended');
      const plan = planPinnedOrder(pinned, sessionIds);
      const moved: Array<[Session, Session]> = [];
      const next = new Map(state.sessions);
      for (const s of pinned) {
        const order = plan.get(s.sessionId);
        if (order === undefined || s.pinOrder === order) continue;
        const after = { ...s, pinOrder: order };
        next.set(s.sessionId, after);
        moved.push([s, after]);
      }
      if (moved.length === 0) return state;
      putOrUndo('/api/pinned-order', { sessionIds: [...sessionIds] }, moved);
      return { sessions: next };
    }),

  toggleMute: (sessionId) =>
    set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      const muted = !session.muted;
      // The level the server will give it (server/alertLevelRouter.ts maps the switch the same way).
      const level = levelAfterMute(ownAlertLevel(session), sessionAlertOf(session).followed, muted);
      const next = new Map(state.sessions);
      next.set(sessionId, level === undefined ? { ...session, muted } : withAlertLevel(session, level));
      // Persist to server
      putOrUndo(`/api/sessions/${encodeURIComponent(sessionId)}/muted`, { muted }, [[session, next.get(sessionId)!]]);
      return { sessions: next };
    }),

  toggleAlert: (sessionId) =>
    set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      const alerted = !session.alerted;
      const level = levelAfterAlert(ownAlertLevel(session), sessionAlertOf(session).followed, alerted);
      const next = new Map(state.sessions);
      next.set(sessionId, level === undefined ? { ...session, alerted } : withAlertLevel(session, level));
      putOrUndo(`/api/sessions/${encodeURIComponent(sessionId)}/alerted`, { alerted }, [[session, next.get(sessionId)!]]);
      return { sessions: next };
    }),

  setAlertLevel: (sessionId, level) =>
    set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      const next = new Map(state.sessions);
      next.set(sessionId, withAlertLevel(session, level));
      putOrUndo(`/api/sessions/${encodeURIComponent(sessionId)}/alert-level`, { level }, [[session, next.get(sessionId)!]]);
      return { sessions: next };
    }),

  setCardEffect: (sessionId, on) =>
    set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      const next = new Map(state.sessions);
      next.set(sessionId, { ...session, cardEffectOff: on ? undefined : true });
      putOrUndo(`/api/sessions/${encodeURIComponent(sessionId)}/alert-level`, { cardEffect: on }, [[session, next.get(sessionId)!]]);
      return { sessions: next };
    }),

  setAlertedMany: (sessionIds, alerted) =>
    set((state) => {
      const changed = sessionIds.filter((id) => {
        const session = state.sessions.get(id);
        return session !== undefined && !!session.alerted !== alerted;
      });
      if (changed.length === 0) return state;
      let said = false;
      const sayOnce = () => {
        if (!said) showToast(changed.length === 1 ? 'That change was not saved' : 'Some of those changes were not saved', 'error', 8000);
        said = true;
      };
      const next = new Map(state.sessions);
      for (const id of changed) {
        const session = state.sessions.get(id);
        if (session) {
          const level = levelAfterAlert(ownAlertLevel(session), sessionAlertOf(session).followed, alerted);
          next.set(id, level === undefined ? { ...session, alerted } : withAlertLevel(session, level));
          putOrUndo(`/api/sessions/${encodeURIComponent(id)}/alerted`, { alerted }, [[session, next.get(id)!]], sayOnce);
        }
      }
      return { sessions: next };
    }),

  // Flips optimistically, same as toggleMute/toggleAlert above — the button
  // previously fired the PUT alone with no local update and no WS broadcast
  // back, so it never visibly changed state on click; only a full reload
  // picked up the server's write. The PUT route is localhost-only (see
  // server/sessionVisibility.ts) so this action is only ever reachable from
  // that same UI, which already can't render for a remote client.
  toggleRemoteVisible: (sessionId) =>
    set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      const remoteVisible = !session.remoteVisible;
      const next = new Map(state.sessions);
      next.set(sessionId, { ...session, remoteVisible });
      putOrUndo(`/api/sessions/${encodeURIComponent(sessionId)}/remote-visible`, { remoteVisible }, [[session, next.get(sessionId)!]]);
      return { sessions: next };
    }),

  // Optimistic flip + fire-and-forget persist, same shape as the toggles
  // above. Reads through the default-ON rule rather than the raw field: an
  // untouched session has `aiPopupEnabled === undefined`, and treating that
  // as false would make the first click a no-op (undefined -> !undefined
  // -> true, i.e. "enable" something already enabled).
  toggleAiPopup: (sessionId) =>
    set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      const aiPopupEnabled = !isAiPopupEnabled(session);
      const next = new Map(state.sessions);
      next.set(sessionId, { ...session, aiPopupEnabled });
      putOrUndo(`/api/sessions/${encodeURIComponent(sessionId)}/ai-popup`, { aiPopupEnabled }, [[session, next.get(sessionId)!]]);
      return { sessions: next };
    }),

  setHookLevel: async (sessionId, lite) => {
    const before = get().sessions.get(sessionId);
    if (!before) return { ok: false, error: 'Session not found' };
    const flip = (on: boolean) => set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      const { hookLevel: _old, ...rest } = session;
      void _old;
      const next = new Map(state.sessions);
      next.set(sessionId, on ? { ...rest, hookLevel: 'lite' } : rest);
      return { sessions: next };
    });
    flip(lite);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/hook-level`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hookLevel: lite ? 'lite' : null }),
      });
      const body: { error?: string; appliesOnRestart?: boolean } | null = await res.json().catch(() => null);
      if (!res.ok) {
        flip(before.hookLevel === 'lite');
        return { ok: false, error: body?.error || `Could not change Automation (HTTP ${res.status})` };
      }
      return { ok: true, appliesOnRestart: body?.appliesOnRestart === true };
    } catch (err) {
      flip(before.hookLevel === 'lite');
      return { ok: false, error: err instanceof Error ? err.message : 'Could not change Automation' };
    }
  },

  setSessionTitle: (sessionId, title) =>
    set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      const trimmed = title.trim();
      if (!trimmed || trimmed === session.title) return state;
      const next = new Map(state.sessions);
      next.set(sessionId, { ...session, title: trimmed });
      saveWords(session, next.get(sessionId)!, 'title');
      return { sessions: next };
    }),

  setSessionRemark: (sessionId, remark) =>
    set((state) => {
      const session = state.sessions.get(sessionId);
      if (!session) return state;
      // Unlike the title, an EMPTY remark is meaningful — it clears the note.
      // So only bail when the value is unchanged, never merely because it's ''.
      const trimmed = remark.trim();
      if (trimmed === (session.remark ?? '')) return state;
      const next = new Map(state.sessions);
      next.set(sessionId, { ...session, remark: trimmed });
      saveWords(session, next.get(sessionId)!, 'remark');
      return { sessions: next };
    }),
}));

/**
 * Saves a change already on screen. When the server didn't take it, what changed goes back, unless something else has
 * changed it since, and a message says so: sharing switched off must never look off while it is still on (Jan 2 2027).
 */
function putOrUndo(url: string, body: object, changes: ReadonlyArray<readonly [before: Session, after: Session]>, say?: () => void): void {
  const undo = () => {
    useSessionStore.setState((state) => {
      const next = new Map(state.sessions);
      for (const [before, after] of changes) {
        const current = next.get(before.sessionId);
        if (!current) continue;
        const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])] as Array<keyof Session>;
        const back = fields.filter((f) => before[f] !== after[f] && current[f] === after[f]).map((f) => [f, before[f]]);
        if (back.length > 0) next.set(before.sessionId, { ...current, ...Object.fromEntries(back) });
      }
      return { sessions: next };
    });
    if (say) say();
    else showToast(`That change to ${changes.length === 1 ? `"${sessionDisplayTitle(changes[0][0])}"` : `${changes.length} sessions`} was not saved`, 'error', 8000);
  };
  fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((res) => { if (!res.ok) undo(); }, undo);
}

/** Saves a name or a remark someone typed; what they typed comes back with Retry. */
function saveWords(before: Session, after: Session, field: 'title' | 'remark'): void {
  const value = after[field] ?? '';
  putOrUndo(`/api/sessions/${encodeURIComponent(before.sessionId)}/${field}`, { [field]: value }, [[before, after]], () => {
    const { setSessionTitle, setSessionRemark } = useSessionStore.getState();
    const words = value.length > 40 ? `${value.slice(0, 39)}…` : value;
    showToast(words ? `Not saved: "${words}"` : 'Remark not cleared', 'error', 8000, {
      label: 'Retry',
      onClick: () => (field === 'title' ? setSessionTitle : setSessionRemark)(before.sessionId, value),
    });
  });
}
