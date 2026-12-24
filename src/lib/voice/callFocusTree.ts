// callFocusTree.ts — what the calls focus panel lists (Dec 24 2026, voice-ui-spec Part 5).
//
//   In a call  — each open call's session (the live call first), with every session below it
//   Pinned     — each pinned session not in a call, with every session below it
//
// "Below" is the session family (Session.openedBy and team members, agentFlow.ts `childrenOf`), any depth. Rows deeper
// than FOCUS_FOLD_DEPTH fold into one "+N more" under their level-3 parent until that parent is expanded (then all of it shows). Each session
// shows once: in a call, else pinned, else under the first tree that reaches it. Finished sessions below are dimmed and
// only the newest FOCUS_FINISHED_KEPT per tree are kept (as AGENTS does); the rest are counted.
import type { Session } from '@/types';
import type { CallsByKey, DesktopCall } from '@/stores/voiceCallStore';
import { childrenOf } from '@/lib/agentFlow';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { callSessionId } from './callPresence';

export const FOCUS_FOLD_DEPTH = 3;
export const FOCUS_FINISHED_KEPT = 5;

export type FocusRow =
  | { type: 'session'; session: Session; depth: number; dimmed: boolean; parentId: string }
  | { type: 'more'; parentId: string; depth: number; count: number };

export interface FocusEntry {
  key: string;
  kind: 'call' | 'pinned';
  /** The card this entry stands for; null for a Call AASC call no central has answered yet. */
  sessionId: string | null;
  session: Session | null;
  title: string;
  call: DesktopCall | null;
  rows: FocusRow[];
  /** Finished sessions below past the newest few. */
  hiddenFinished: number;
}

export interface FocusGroups {
  inCall: FocusEntry[];
  pinned: FocusEntry[];
}

interface Input {
  sessions: ReadonlyMap<string, Session>;
  calls: CallsByKey;
  cardOfCentral: (centralId: string) => string | undefined;
  /** Level-3 parents whose "+N more" was opened. */
  expanded: ReadonlySet<string>;
}

const isOpen = (c: DesktopCall) => c.phase === 'starting' || c.phase === 'live';
const finished = (s: Session) => s.status === 'ended';

/** Children in show order: those still running as found, then the finished ones newest first. */
function orderedChildren(parent: Session, sessions: ReadonlyMap<string, Session>): Session[] {
  const kids = childrenOf(parent, sessions);
  return [...kids.filter((k) => !finished(k)), ...kids.filter(finished).sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))];
}

function subtreeSize(root: Session, sessions: ReadonlyMap<string, Session>, claimed: Set<string>): number {
  let n = 0;
  for (const kid of orderedChildren(root, sessions)) {
    if (claimed.has(kid.sessionId)) continue;
    claimed.add(kid.sessionId);
    n += 1 + subtreeSize(kid, sessions, claimed);
  }
  return n;
}

/** The newest finished sessions below `root` (not yet claimed), by id. */
function keptFinished(root: Session, sessions: ReadonlyMap<string, Session>, claimed: ReadonlySet<string>): Set<string> {
  const found: Session[] = [];
  const seen = new Set<string>([root.sessionId]);
  const stack = [root];
  while (stack.length > 0) {
    for (const kid of childrenOf(stack.pop() as Session, sessions)) {
      if (seen.has(kid.sessionId) || claimed.has(kid.sessionId)) continue;
      seen.add(kid.sessionId);
      if (finished(kid)) found.push(kid);
      stack.push(kid);
    }
  }
  found.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
  return new Set(found.slice(0, FOCUS_FINISHED_KEPT).map((x) => x.sessionId));
}

function treeOf(root: Session, input: Input, claimed: Set<string>): { rows: FocusRow[]; hiddenFinished: number } {
  const rows: FocusRow[] = [];
  const kept = keptFinished(root, input.sessions, claimed);
  let hiddenFinished = 0;
  // `shownParent`: the nearest ancestor that has a row (a hidden finished session has none; its children take its place).
  const walk = (parent: Session, depth: number, unfolded: boolean, shownParent: string): void => {
    const open = unfolded || input.expanded.has(parent.sessionId);
    for (const kid of orderedChildren(parent, input.sessions)) {
      if (claimed.has(kid.sessionId)) continue;
      if (depth > FOCUS_FOLD_DEPTH && !open) {
        // Fold this child and all its siblings still to come into one "+N more".
        let count = 0;
        for (const rest of orderedChildren(parent, input.sessions)) {
          if (claimed.has(rest.sessionId)) continue;
          claimed.add(rest.sessionId);
          count += 1 + subtreeSize(rest, input.sessions, claimed);
        }
        if (count > 0) rows.push({ type: 'more', parentId: parent.sessionId, depth, count });
        return;
      }
      claimed.add(kid.sessionId);
      if (finished(kid) && !kept.has(kid.sessionId)) {
        // Hidden, but not what runs below it (code review, Dec 24 2026): its children stand in its place, at its depth;
        // only finished sessions are counted.
        hiddenFinished += 1;
        walk(kid, depth, open, shownParent);
        continue;
      }
      rows.push({ type: 'session', session: kid, depth, dimmed: finished(kid), parentId: shownParent });
      walk(kid, depth + 1, open && depth > FOCUS_FOLD_DEPTH, kid.sessionId);
    }
  };
  walk(root, 1, false, root.sessionId);
  return { rows, hiddenFinished };
}

export function buildFocusGroups(input: Input): FocusGroups {
  const open = Object.values(input.calls).filter(isOpen);
  // The live call leads, then the rest oldest first.
  const ordered = [...open.filter((c) => c.phase === 'live' && !c.paused), ...open.filter((c) => !(c.phase === 'live' && !c.paused))];
  const claimed = new Set<string>();
  const callRoots = ordered.map((call) => {
    const sessionId = callSessionId(call, input.cardOfCentral);
    const session = sessionId ? input.sessions.get(sessionId) ?? null : null;
    if (session) claimed.add(session.sessionId);
    return { call, session, sessionId: session ? sessionId : null };
  });
  const pinnedRoots = [...input.sessions.values()].filter((s) => s.pinned && !finished(s) && !claimed.has(s.sessionId));
  for (const p of pinnedRoots) claimed.add(p.sessionId);

  const inCall: FocusEntry[] = callRoots.map(({ call, session, sessionId }) => {
    const tree = session ? treeOf(session, input, claimed) : { rows: [], hiddenFinished: 0 };
    return {
      key: call.key, kind: 'call', sessionId, session, title: session ? sessionDisplayTitle(session) : call.target.title, call, ...tree,
    };
  });
  const pinned: FocusEntry[] = pinnedRoots.map((session) => ({
    key: `pinned:${session.sessionId}`, kind: 'pinned', sessionId: session.sessionId, session, title: sessionDisplayTitle(session),
    call: null, ...treeOf(session, input, claimed),
  }));
  return { inCall, pinned };
}
