/**
 * LiveBoard — the LIVE page on a desktop with the 3D scene off, once there
 * are sessions: a card per session, each opening its session panel, filters
 * for "what is busy" and "what is waiting on me", and above them the one-time
 * tip or, on a new device, the Getting started guide (FirstRunGuide).
 *
 * Which sessions and in what order is lib/liveBoard.ts (the rail's order, so
 * nothing shuffles between the two); titles go through sessionDisplayTitle
 * and statuses through the rail's own names, colours and icons. A card also
 * carries its room (the strip's colour for it), a note (the user's remark, else
 * the last prompt a person typed) and how long a quiet session has been quiet.
 *
 * Each card has its own kill button (the panel's skull and its confirm, aimed
 * at that card's session), and the board can be sorted by room or by project:
 * the same cards under one heading per room or per folder (`boardGroups`).
 */
import { Fragment, useCallback, useId, useMemo, useRef, useState, type CSSProperties, type FocusEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Session } from '@/types';
import {
  BOARD_FILTERS,
  BOARD_SORTS,
  boardCounts,
  boardGroups,
  boardNote,
  cardRoom,
  holdOrder,
  matchesBoardFilter,
  needsYou,
  quietFor,
  roomBySession,
  type BoardFilter,
  type CardRoom,
} from '@/lib/liveBoard';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { LIMIT, PROCEED, displayStatus, limitLabel, statusColor, statusLabel } from '@/lib/sessionStatusStyle';
import { formatMemory } from '@/lib/memoryFormat';
import { useSessionMemoryStore } from '@/stores/sessionMemoryStore';
import { detectCli } from '@/lib/cliDetect';
import { openSessionPanel } from '@/lib/liveSession';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useBoardClock, useFirstRunGuideVisible, useLiveHint } from '@/hooks/useLiveBoard';
import { tooltips } from '@/lib/tooltips';
import { useRoomStore } from '@/stores/roomStore';
import { startSessionDrag, useSessionRoomDrop } from '@/hooks/useSessionRoomDrop';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useUiStore, SESSION_KILL_MODAL_ID } from '@/stores/uiStore';
import StatusBadge from '@/components/session/StatusBadge';
import KillConfirmModal from '@/components/session/KillConfirmModal';
import Field from '@/components/ui/Field';
import IconButton from '@/components/ui/IconButton';
import NativeSelect from '@/components/ui/NativeSelect';
import { PhoneIcon, SkullIcon } from '@/components/ui/icons';
import SessionCallMark from '@/components/voice/SessionCallMark';
import { useCardCallDescription } from '@/hooks/useCardCallDescription';
import { useSessionCall } from '@/hooks/useSessionCall';
import LiveHintCallout from './LiveHintCallout';
import FirstRunGuide from './FirstRunGuide';
import styles from '@/styles/modules/LiveBoard.module.css';

const CLI_NAMES = { claude: 'Claude', codex: 'Codex' } as const;

const NO_MATCH_TEXT: Record<BoardFilter, string> = {
  all: 'No sessions to show.',
  working: 'Nothing is working right now.',
  'needs-you': 'Nothing needs you right now.',
};

interface LiveBoardProps {
  /** Already in board order (`boardSessions`). */
  sessions: Session[];
}

interface BoardCardProps {
  session: Session;
  room: CardRoom | null;
  /** The board's clock, for "quiet for". */
  now: number;
  onOpen: (id: string) => void;
  onKill: (id: string) => void;
  /** Sorted by room, it may be dragged onto another room's group (useSessionRoomDrop). */
  draggable?: boolean;
}

/** The 📞 of a session whose call is paused (Dec 24 2026). */
const RESUME_LABEL = 'Resume call';

function BoardCard({ session, room, now, onOpen, onKill, draggable = false }: BoardCardProps) {
  const noteId = useId();
  const shaking = useCardEffectStore((s) => s.shaking.has(session.sessionId));
  const callId = useId();
  const callText = useCardCallDescription(session);
  const title = sessionDisplayTitle(session);
  // While its last answer asks you to proceed the card shows that, not "Idle" (Oct 23 2026).
  const shown = displayStatus(session);
  // A usage limit says when it lifts: "Limit reached · resets 1:30pm".
  const label = shown === LIMIT ? limitLabel(session.interruption) : statusLabel(shown);
  const project = session.projectName && session.projectName !== title ? session.projectName : '';
  const cli = detectCli(session);
  const quiet = quietFor(session, now);
  const note = boardNote(session);
  // 📞 (Dec 9 2026): the terminal toolbar's call, offered for the sessions that can be called.
  const call = useSessionCall(session.terminalId, false);
  // What this session's terminal holds (server/sessionMemory.ts); absent while asleep or unread.
  const memoryBytes = useSessionMemoryStore((s) => s.sample?.bySession[session.sessionId]);
  // The name leads with the title and carries the status, project, room and age
  // shown on the card (the CLI name is not in it, as before); the note is long,
  // so it describes the card instead of joining its name.
  const name = [
    `Open ${title}`,
    label,
    project,
    room && `Room ${room.name}`,
    quiet && `quiet for ${quiet}`,
    memoryBytes !== undefined && `using ${formatMemory(memoryBytes)} of memory`,
  ].filter(Boolean).join(' — ');
  return (
    <li className={styles.cell} data-callable={call.onCall ? '' : undefined}>
      <button
        type="button"
        className={styles.card}
        // The Getting started guide's Show me rings the first card (lib/guideHighlight.ts).
        data-guide="card"
        data-session-id={session.sessionId}
        data-session-card={session.sessionId}
        data-shaking={shaking ? '' : undefined}
        data-status={session.status}
        data-needs-you={needsYou(shown) ? 'true' : undefined}
        data-proceed={shown === PROCEED ? 'true' : undefined}
        style={{ '--status-color': statusColor(shown) } as CSSProperties}
        aria-label={name}
        aria-describedby={[note && noteId, callText && callId].filter(Boolean).join(' ') || undefined}
        onClick={() => onOpen(session.sessionId)}
        draggable={draggable || undefined}
        onDragStart={draggable ? (e) => startSessionDrag(e, session.sessionId) : undefined}
      >
        <span className={styles.cardTop}>
          <span className={styles.statusLine}>
            <StatusBadge status={shown} label={label} className={styles.status} />
            {quiet && <span className={styles.age}>{quiet}</span>}
            {memoryBytes !== undefined && <span className={styles.memory}>{formatMemory(memoryBytes)}</span>}
          </span>
          {/* Only the exception is marked: nearly every card is Claude (AASC-11). */}
          {cli && cli !== 'claude' && <span className={styles.cli}>{CLI_NAMES[cli]}</span>}
        </span>
        {/* 📞 while it owns a voice call (Dec 24 2026): green live, grey paused, amber waiting. */}
        <span className={styles.title}><SessionCallMark session={session} />{title}</span>
        {callText && <span id={callId} hidden>{callText}</span>}
        {note && (
          <span id={noteId} className={styles.note} title={note.text} data-kind={note.kind}>
            {note.text}
          </span>
        )}
        {(project || room) && (
          <span className={styles.footer}>
            {project && <span className={styles.project} title={project}>{project}</span>}
            {room && (
              <span
                className={styles.room}
                style={room.color ? ({ '--room-color': room.color } as CSSProperties) : undefined}
              >
                <span className={styles.roomDot} aria-hidden="true" />
                <span className={styles.roomName} title={room.name}>{room.name}</span>
              </span>
            )}
          </span>
        )}
      </button>
      {/* Beside the card, not in it: a button inside a button is invalid, and its
          click would open the panel too. Always shown, so a finger can reach it. */}
      <span className={styles.cardKill}>
        {call.onCall && (
          <IconButton
            size="sm"
            label={call.blockedBy ? tooltips.termCallBlocked.label : call.paused ? RESUME_LABEL : call.active ? tooltips.termCallEnd.label : tooltips.termCall.label}
            ariaLabel={`${call.paused ? `${RESUME_LABEL} with` : call.active ? tooltips.termCallEnd.label : tooltips.termCall.label} ${title}`}
            description={call.blockedBy ? `Codex voice is on in ${call.blockedBy}. Turn it off with 🎙 there to call.` : call.paused ? 'Its call is paused: go back to it. The live call pauses.' : call.active ? tooltips.termCallEnd.description : tooltips.termCall.description}
            pressed={call.active}
            aria-disabled={call.blockedBy ? true : undefined}
            className={call.active ? styles.callLive : undefined}
            onClick={call.blockedBy ? undefined : call.onCall}
          >
            <PhoneIcon filled={call.active} />
          </IconButton>
        )}
        <IconButton
          size="sm"
          tone="danger"
          label={tooltips.ctrlKill.label}
          ariaLabel={`${tooltips.ctrlKill.label} ${title}`}
          description={tooltips.ctrlKill.description}
          onClick={() => onKill(session.sessionId)}
        >
          <SkullIcon />
        </IconButton>
      </span>
    </li>
  );
}

export default function LiveBoard({ sessions }: LiveBoardProps) {
  const headingId = useId();
  const [filter, setFilter] = useState<BoardFilter>('all');
  const counts = useMemo(() => boardCounts(sessions), [sessions]);
  const rooms = useRoomStore((s) => s.rooms);
  const roomOf = useMemo(() => roomBySession(rooms), [rooms]);
  const sort = useUiStore((s) => s.liveBoardSort);
  const setSort = useUiStore((s) => s.setLiveBoardSort);
  const openSessionKill = useUiStore((s) => s.openSessionKill);
  const killOpen = useUiStore((s) => s.activeModal === SESSION_KILL_MODAL_ID);
  const now = useBoardClock();
  const filtered = useMemo(
    () => sessions.filter((s) => matchesBoardFilter(displayStatus(s), filter)),
    [sessions, filter],
  );
  // While the pointer or focus is on the cards, hold their order (lib/liveBoard.ts
  // `holdOrder`): a status change must not slide another card under a click.
  const [heldIds, setHeldIds] = useState<string[] | null>(null);
  const shown = useMemo(() => holdOrder(filtered, heldIds), [filtered, heldIds]);
  const groups = useMemo(() => boardGroups(shown, sort, rooms, roomOf), [shown, sort, rooms, roomOf]);
  // Dec 16 2026: sorted by room, a card dragged onto another room's group moves there, as in the strip.
  const sessionDrop = useSessionRoomDrop();
  const dragToRoom = sort === 'room';
  const onCards = useRef({ pointer: false, focus: false });
  const setOnCards = (where: 'pointer' | 'focus', on: boolean) => {
    onCards.current[where] = on;
    const hold = onCards.current.pointer || onCards.current.focus;
    setHeldIds((prev) => (hold ? (prev ?? shown.map((s) => s.sessionId)) : null));
  };
  const onCardsBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOnCards('focus', false);
  };
  const hint = useLiveHint(true);
  const { dismiss } = hint;
  const guideVisible = useFirstRunGuideVisible();

  // A card click is one of the three things the tip teaches, so it retires it.
  const open = useCallback((sessionId: string) => {
    dismiss();
    openSessionPanel(sessionId);
    // The session already open may lie under another computer's: only selecting it anew would leave that one.
    useRemoteViewStore.getState().clear();
  }, [dismiss]);

  return (
    <section className={styles.board} data-session-list="board" aria-labelledby={headingId}>
      {guideVisible && <FirstRunGuide firstSessionId={shown[0]?.sessionId ?? sessions[0]?.sessionId ?? null} />}
      {hint.visible && <LiveHintCallout onDismiss={dismiss} />}

      <header className={styles.header}>
        <h2 id={headingId} className={styles.heading}>
          Sessions <span className={styles.headingCount}>({sessions.length})</span>
        </h2>
        <Field label="Sort" className={styles.sort}>
          <NativeSelect value={sort} onChange={setSort} options={BOARD_SORTS} />
        </Field>
        <div className={styles.filters} role="group" aria-label="Show sessions">
          {BOARD_FILTERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={styles.filter}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {label}{' '}
              <span className={styles.filterCount}>{counts[id]}</span>
            </button>
          ))}
        </div>
      </header>

      {shown.length > 0 ? (
        // The hold covers every group: a card must not slide under the pointer
        // from one group's list into another's.
        <div
          className={styles.cards}
          onPointerEnter={() => setOnCards('pointer', true)}
          onPointerLeave={() => setOnCards('pointer', false)}
          onFocus={() => setOnCards('focus', true)}
          onBlur={onCardsBlur}
        >
          {groups.map((group, i) => {
            const groupHeadingId = `${headingId}-g${i}`;
            const list = (
              <ul className={styles.grid} aria-labelledby={group.label === null ? undefined : groupHeadingId}>
                {group.sessions.map((session) => (
                  <BoardCard
                    key={session.sessionId}
                    session={session}
                    room={cardRoom(roomOf.get(session.sessionId), rooms.length > 0)}
                    now={now}
                    onOpen={open}
                    onKill={openSessionKill}
                    draggable={dragToRoom}
                  />
                ))}
              </ul>
            );
            if (group.label === null) return <Fragment key={group.key}>{list}</Fragment>;
            // A room heading carries its chips' dot (Common Area's dim one); a
            // folder gets none, so a colour on this page always means a room.
            const dot = group.kind === 'room' || group.kind === 'common';
            return (
              <section
                key={group.key}
                className={styles.group}
                style={group.color ? ({ '--room-color': group.color } as CSSProperties) : undefined}
                {...(dragToRoom && group.roomId ? sessionDrop.dropProps(group.roomId) : {})}
              >
                <h3
                  id={groupHeadingId}
                  className={styles.groupHeading}
                  style={group.color ? ({ '--room-color': group.color } as CSSProperties) : undefined}
                >
                  {dot && <span className={styles.roomDot} aria-hidden="true" />}
                  <span className={styles.groupName}>{group.label}</span>{' '}
                  <span className={styles.headingCount}>({group.sessions.length})</span>
                </h3>
                {list}
              </section>
            );
          })}
        </div>
      ) : (
        <p className={styles.noMatch}>{NO_MATCH_TEXT[filter]}</p>
      )}

      {/* Portaled: the board is a scroller, and the dialog must cover the window. */}
      {killOpen && createPortal(<KillConfirmModal />, document.body)}
    </section>
  );
}
