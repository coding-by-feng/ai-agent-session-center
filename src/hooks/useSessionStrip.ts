/**
 * useSessionStrip — the session list the strip shows, read from the stores:
 * the numbered order, the room filter, the PINNED, ACTIVE NOW and FINISHED
 * frames and the frames of the chosen view (lib/sessionStrip.ts). Desktop only: SessionSwitcher
 * is the one caller (the classic phone drawer went in AASC-48), and PINNED
 * (`showPinned`) is the desktop strip's. The phone app's Sessions list calls
 * buildStripItems itself, without it.
 *
 * useCompletionAttention — which sessions finished a turn while you were
 * looking at another one (the strip's green ✓, lib/sessionAttention.ts).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useUiStore } from '@/stores/uiStore';
import { useBuiltinSeatsOffered } from '@/hooks/useBuiltinSeat';
import { useMcpStore } from '@/stores/mcpStore';
import { useCentralSessionsShown } from '@/stores/centralFeatureStore';
import { detectCli } from '@/lib/cliDetect';
import { isListedSession, numberedSessions, sortSessionsByActivity } from '@/lib/sessionSort';
import { RECENT_TICK_MS, type RecentOrder } from '@/lib/recentSessions';
import { isActiveNow, pickActiveNow } from '@/lib/activeNow';
import { pickFinished } from '@/lib/finishedRoom';
import { useAttentionStore } from '@/stores/attentionStore';
import { useSessionOnScreen } from './useSessionOnScreen';
import { buildStripItems, filterByRooms, filterBySearch, type StripItem } from '@/lib/sessionStrip';
import { ancestorsOf } from '@/lib/roomTree';
import { filterByProjects } from '@/lib/railTags';
import { IS_LITE } from '@/lib/edition';
import { useLabelStore } from '@/stores/labelStore';
import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
import { putDownToday } from '@/lib/recentPutDown';
import { flashOf } from '@/lib/cardEffect';
import { nextCompletionAttention } from '@/lib/sessionAttention';
import type { Session } from '@/types';

/**
 * The Active now frame's session ids. Only listed sessions: an AI popup
 * (`isFloating`) belongs to its popup, and listing it left a card behind after the popup
 * was closed, until the CLI's SessionEnd arrived.
 */
export function recentRailIds(
  sessions: ReadonlyMap<string, Session>, now: number, putDown: readonly string[] = [],
  order: RecentOrder = 'active',
): string[] {
  // Put down today (recentPutDown.ts): out of this frame, still in its room.
  const listed = [...sessions.values()].filter((s) => isListedSession(s) && !putDown.includes(s.sessionId));
  return pickActiveNow(listed, now, order).map((s) => s.sessionId);
}

const NO_PROJECT_KEYS: ReadonlySet<string> = new Set();

export interface SessionStrip {
  /** Every listed session in strip order (status order; recency in the Recent view). */
  sortedSessions: Session[];
  /** A session's number: its place in the status order, whatever the view. 1-based. */
  sessionIndexMap: Map<string, number>;
  /** The current session's number, or -1 when it is not listed. */
  currentIndex: number;
  /** Ids of the sessions that have not ended. */
  activeSessionIds: Set<string>;
  /** Rooms that hold a live session: the ones the room filter can show. */
  availableRooms: Room[];
  /** What the room filter, then the project filter (rail tag cloud), lets through, in strip order. */
  filteredSessions: Session[];
  /** What the search box then lets through (all of filteredSessions when it is empty). */
  matchedSessions: Session[];
  /** A search is typed: the built-in frames step aside and folded frames open. */
  searching: boolean;
  /** The frames and loose cards, in the order they are drawn. */
  items: StripItem[];
  /** Sessions put down from Active now today that would be in it, in the order they were put down (its header's Put back list). */
  recentPutDown: Session[];
}

export function useSessionStrip(
  sessions: Map<string, Session>,
  currentSessionId: string,
  searchQuery = '',
): SessionStrip {
  const sessionSortMode = useUiStore((s) => s.sessionSortMode);
  const projectOrder = useUiStore((s) => s.projectOrder);
  const selectedRoomIds = useUiStore((s) => s.selectedRoomIds);
  // The rail tag cloud's project filter is Full only: Lite has no chip to clear a saved one with.
  const storedProjectKeys = useUiStore((s) => s.selectedProjectKeys);
  const selectedProjectKeys = IS_LITE ? NO_PROJECT_KEYS : storedProjectKeys;
  const recentOrder = useUiStore((s) => s.recentRoomOrder);
  // No CENTRAL frame while central sessions are off (centralFeatureStore).
  const showCentral = useCentralSessionsShown();
  const seatsOffered = useBuiltinSeatsOffered();
  const globalSeatId = useMcpStore((s) => [...s.centrals.values()].find((c) => c.builtin === 'global')?.centralId);
  const rooms = useRoomStore((s) => s.rooms);
  const sortByActivity = sessionSortMode === 'activity';

  // Derive a stable content signature from `sessions`. The Map reference changes
  // on every session update (pattern `new Map(...)`), but if the visible fields
  // haven't changed the downstream memos don't need to rerun.  This moves the
  // O(N) sort + filter off the hot path for ~95% of session-update events.
  //
  // `lastActivityAt` is only part of the signature in activity-sort mode: it
  // ticks on every hook event, so including it always would defeat the gating
  // above — but leaving it out in activity mode would freeze the list, since
  // nothing else changes when a session merely stays busy.
  const sessionsSignature = useMemo(() => {
    const parts: string[] = [];
    sessions.forEach((s) => {
      const activity = sortByActivity ? `|${s.lastActivityAt ?? 0}` : '';
      // projectPath and sshHost are what the Projects view groups by; a session
      // whose directory changes (an SSH session follows its hook's cwd) has to
      // move frames without waiting for some other field to change.
      // pendingProceedAt: the card's P (its answer asks you to proceed) comes and goes with no other change.
      // compacting: so does its spinner, since a compaction leaves the status alone.
      // backgroundTaskCount: so does "working in the background" (a later Stop lists the shells as finished).
      // interruption: so does the usage limit's hourglass, which leaves the status alone too.
      // detectCli: the card's Claude/Codex mark, when the CLI is identified after the card first drew.
      // remark: the search box reads it, and a remark can change from another device with nothing else.
      // pinOrder: a drag in PINNED (here or on another device) moves cards and their numbers, nothing else.
      // pendingRequest and the last prompt's time date the moment a card glows for (cardEffect.ts flashOf), and alertLevel
      // and cardEffectOff decide whether it glows: without them a card and the ✓✓ count could disagree (Dec 30 2026).
      const flash = flashOf(s);
      parts.push(`${s.sessionId}|${flash.kind}:${flash.askedAt ?? ''}:${s.alertLevel ?? ''}:${s.cardEffectOff ? 1 : 0}|${s.status}|${s.pendingProceedAt ?? ''}|${s.compacting?.since ?? ''}|${s.backgroundTaskCount ?? 0}|${s.interruption?.kind ?? ''}:${s.interruption?.detectedAt ?? ''}|${detectCli(s) ?? ''}|${s.pinned ? 1 : 0}:${s.pinOrder ?? ''}|${s.title ?? ''}|${s.projectName ?? ''}|${s.projectPath ?? ''}|${s.sshHost ?? ''}|${s.colorIndex ?? ''}|${s.accentColor ?? ''}|${s.terminalId ?? ''}|${s.remark ?? ''}${activity}`);
    });
    parts.sort();
    return parts.join('\n');
  }, [sessions, sortByActivity]);

  // Build the globally indexed session list (all active, sorted). The current
  // session stays IN it: dropping it (the strip began as a "switch to another
  // session" list) also removed any room whose only session was the current
  // one, so the room you were working in vanished from the rail.
  const { sortedSessions, sessionIndexMap, currentIndex } = useMemo(() => {
    // The badge numbers. numberedSessions is shared with Alt+⌘+1…9 and the
    // "go to session #" box, so a number typed is the number shown here.
    const allActive = numberedSessions(sessions.values());
    // The index map is always built from the status ordering above, never from
    // the activity ordering: these numbers are the session's identity in the
    // strip (and in keyboard switching), so flat mode must reorder rows without
    // renumbering them.
    const indexMap = new Map<string, number>();
    let curIdx = -1;
    allActive.forEach((s, i) => {
      indexMap.set(s.sessionId, i + 1);
      if (s.sessionId === currentSessionId) curIdx = i + 1;
    });
    return {
      sortedSessions: sortByActivity ? sortSessionsByActivity(allActive) : allActive,
      sessionIndexMap: indexMap,
      currentIndex: curIdx,
    };
    // `sessionsSignature` covers field changes; `sessions` ref is intentionally
    // excluded so unchanged-content re-renders skip the sort.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionsSignature, currentSessionId, sortByActivity]);

  // ---- Built-in Active now frame (Rooms and Projects views: each session is also listed in its own room or project) ----
  // Membership depends on the clock too (background work and a compaction age out, a put-down ends at midnight), and no
  // update arrives to say so. The tick re-checks once a minute.
  const [recentNow, setRecentNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setRecentNow(Date.now()), RECENT_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  // The ids in order, as one string. It is rebuilt from the fresh
  // `sessions` on every update and tick, but it only changes when a session
  // joins, leaves or moves, so everything downstream stays put otherwise.
  // Sessions put down today stay out; the minute tick also brings them back at midnight.
  const putDownState = useRecentPutDownStore((s) => s.putDown);
  const putDownIds = useMemo(() => putDownToday(putDownState, recentNow), [putDownState, recentNow]);
  const recentIdsKey = useMemo(
    () => (sessionSortMode === 'activity' ? '' : recentRailIds(sessions, recentNow, putDownIds, recentOrder).join('\n')),
    [sessions, sessionSortMode, recentNow, recentOrder, putDownIds],
  );
  // FINISHED (Jan 2 2027): finished and not opened since, by the Mac's record. One string, for the same reason.
  const records = useAttentionStore((s) => s.records);
  const seenId = useSessionOnScreen(currentSessionId);
  const finishedIdsKey = useMemo(
    () => (sessionSortMode === 'activity' ? '' : pickFinished([...sessions.values()].filter(isListedSession), records, seenId, recentNow).join('\n')),
    [sessions, sessionSortMode, records, seenId, recentNow],
  );
  // The put-down sessions that would be listed, for ACTIVE NOW's Put back list.
  const recentPutDown = useMemo(
    () => putDownIds.flatMap((id) => {
      const s = sessions.get(id);
      return s && isListedSession(s) && isActiveNow(s) ? [s] : [];
    }),
    [sessions, putDownIds],
  );

  // Rooms that have at least one session in the current active list
  const activeSessionIds = useMemo(() => {
    const ids = new Set<string>();
    sessions.forEach((s) => { if (s.status !== 'ended') ids.add(s.sessionId); });
    return ids;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionsSignature]);
  const availableRooms = useMemo(
    () => rooms.filter((r) => r.sessionIds.some((id) => activeSessionIds.has(id))),
    [rooms, activeSessionIds],
  );

  // Apply the room filter, then the project filter (the rail tag cloud, Dec 24 2026: with both on, a session must
  // match both). It treats the current session's card like any other; the header above the strip always shows it.
  const filteredSessions = useMemo(
    () => filterByProjects(filterByRooms(sortedSessions, selectedRoomIds, rooms), selectedProjectKeys),
    [sortedSessions, selectedRoomIds, rooms, selectedProjectKeys],
  );

  // Then the search box, on top of the room filter. A search lists each match
  // once: CENTRAL, PINNED, ACTIVE NOW and FINISHED only repeat cards that are in a room below.
  const labels = useLabelStore((s) => s.labels);
  const searching = searchQuery.trim() !== '';
  const matchedSessions = useMemo(
    () => filterBySearch(filteredSessions, searchQuery, {
      numberOf: (id) => sessionIndexMap.get(id),
      labelOf: (id) => labels[id],
    }),
    [filteredSessions, searchQuery, sessionIndexMap, labels],
  );

  const items = useMemo(
    () => buildStripItems({
      filtered: matchedSessions,
      all: sortedSessions,
      rooms,
      mode: sessionSortMode,
      recentIds: recentIdsKey && !searching ? recentIdsKey.split('\n') : [],
      finishedIds: finishedIdsKey && !searching ? finishedIdsKey.split('\n') : [],
      // PINNED has no hide toggle since Dec 16 2026 (a hidden frame looked lost); it folds, like ACTIVE NOW.
      showPinned: !searching,
      showCentral: showCentral && !searching,
      keepCentral: seatsOffered && !searching,
      globalSeatId,
      keepRecent: recentPutDown.length > 0 && !searching,
      projectOrder,
      // An empty sub-room is a row to drop a session on (Dec 15 2026): not in a search, nor for a room the filter leaves out.
      showEmptySubRoom: (sub) => !searching
        && (selectedRoomIds.size === 0 || selectedRoomIds.has(sub.id) || ancestorsOf(rooms, sub).some((r) => selectedRoomIds.has(r.id))),
    }),
    [matchedSessions, sortedSessions, rooms, sessionSortMode, recentIdsKey, finishedIdsKey, showCentral, seatsOffered, globalSeatId, searching, recentPutDown.length, projectOrder, selectedRoomIds],
  );

  return {
    sortedSessions, sessionIndexMap, currentIndex, activeSessionIds, availableRooms,
    filteredSessions, matchedSessions, searching, items, recentPutDown,
  };
}

/**
 * Sessions that finished work (moved to "waiting") while another session was
 * open, and have not been viewed since. Returns the set and `acknowledge(id)`,
 * for the click that opens one. Viewing a session acknowledges it too, however
 * it became current (the sidebar, Cmd+N, Cmd+E, a swipe).
 *
 * Worked out while rendering from the previous session list (kept in state),
 * not in an effect: lib/sessionAttention.ts `nextCompletionAttention` compares
 * each session's status with the one before.
 */
/** Each session's status, and a key that changes only when an id or a status does. */
function statusSnapshot(sessions: Map<string, Session>): { key: string; statuses: Map<string, { status: string }> } {
  const statuses = new Map<string, { status: string }>();
  const parts: string[] = [];
  sessions.forEach((s, id) => {
    statuses.set(id, { status: s.status });
    parts.push(`${id}\u0000${s.status}`);
  });
  return { key: parts.join('\n'), statuses };
}

export function useCompletionAttention(
  sessions: Map<string, Session>,
  currentSessionId: string,
): [ReadonlySet<string>, (id: string) => void] {
  const [tracked, setTracked] = useState(() => ({
    ...statusSnapshot(sessions),
    currentSessionId,
    ids: new Set<string>() as ReadonlySet<string>,
  }));
  let ids = tracked.ids;
  // Only a status change, a session coming or going, or a switch can change the
  // set, so only those store a new snapshot: most session updates (a tool call
  // while working) change none of them and cost no second render.
  const snapshot = statusSnapshot(sessions);
  if (tracked.key !== snapshot.key || tracked.currentSessionId !== currentSessionId) {
    ids = nextCompletionAttention(tracked.ids, tracked.statuses, sessions, currentSessionId);
    setTracked({ ...snapshot, currentSessionId, ids });
  }

  const acknowledge = useCallback((id: string) => {
    setTracked((prev) => {
      if (!prev.ids.has(id)) return prev;
      const next = new Set(prev.ids);
      next.delete(id);
      return { ...prev, ids: next };
    });
  }, []);

  return [ids, acknowledge];
}
