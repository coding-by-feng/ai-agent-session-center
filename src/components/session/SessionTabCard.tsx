/**
 * SessionTabCard — one session's card in the session list (rail and top bar): status, name, badges, and the
 * Pin, Put down, Proceed and Kill buttons on it.
 */
import { useCallback, useState, useRef, useEffect, useId } from 'react';
import type { Room, Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { roomColor } from '@/lib/roomColor';
import { useLabelStore } from '@/stores/labelStore';
import { useQueueStore } from '@/stores/queueStore';
import { startRemoteSessionDrag, startSessionDrag } from '@/hooks/useSessionRoomDrop';
import CentralBadge from './CentralBadge';
import WorkerBadge from './WorkerBadge';
import SessionCallMark from '@/components/voice/SessionCallMark';
import { useCardCallDescription } from '@/hooks/useCardCallDescription';
import { isAlerting } from '@/lib/alertNotify';
import { cardEffectOf, cardToneOf, stillStopped } from '@/lib/cardEffect';
import { IS_LITE } from '@/lib/edition';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useSessionAlert } from '@/lib/sessionAlertLevel';
import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
import { PutDownIcon } from './SessionFrameIcons';
import { PinIcon, QueueBadgeIcon, SkullIcon } from '@/components/ui/icons';
import { KILL_MODAL_ID } from './KillConfirmModal';
import Tooltip from '@/components/ui/Tooltip';
import SessionPromptPeek from './SessionPromptPeek';
import { PEEK_HOVER_DELAY_MS } from '@/lib/promptPeek';
import { tooltips } from '@/lib/tooltips';
import { ASLEEP, BACKGROUND, LIMIT, PROCEED, STATUS_COLORS, STATUS_LEGEND, busyMark, isUsageLimited, limitLabel, proceedShown, statusColor, statusLabel as statusWords } from '@/lib/sessionStatusStyle';
import { detectAgentKind } from '@/lib/cliDetect';
import { faultLabel } from '@/lib/resumeWatchdog';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import StatusGlyph from './StatusGlyph';
import type { CardHost } from './remoteCardHost';
import styles from '@/styles/modules/DetailPanel.module.css';

/** The rail P's name (Oct 23 2026): what is owed, and since when. */
function proceedTitle(at: number | null | undefined, shellsRunning = false): string {
  const since = at ? ` (since ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})` : '';
  // The P hides the background ↻ (Dec 2 2026), so its name keeps that fact.
  return `Asks you to proceed${since}${shellsRunning ? ' · background shells still running' : ''}. Click to send “proceed”`;
}

/** A copy card's room: its own line on a card, inline after the status on a rail card. */
function roomPathNode(roomPath: { room: Room; label: string }, className: string, noun = 'Room') {
  return (
    <span
      className={className}
      data-testid="session-room-path"
      title={`${noun}: ${roomPath.label}`}
      style={{ '--room-color': roomColor(roomPath.room) } as React.CSSProperties}
    >
      <span className={styles.sessionTabRoomDot} aria-hidden="true" />
      <span className={styles.sessionTabRoomName}>{roomPath.label}</span>
    </span>
  );
}

export default function SessionTabCard({
  session,
  isCurrent = false,
  isCopy = false,
  canPutDown = false,
  canDrag = true,
  onSwitch,
  index,
  needsAttention,
  roomPath = null,
  host,
}: {
  session: Session;
  /** A built-in frame's copy: the room (and parent room) the session sits in, drawn under the title (Dec 16 2026). */
  roomPath?: { room: Room; parent?: Room; label: string } | null;
  /** The session this panel is showing — listed like the rest, marked apart. */
  isCurrent?: boolean;
  /** This card is a built-in frame's (PINNED, ACTIVE NOW) second listing of the
   *  session. It looks the same, but leaves aria-current to the copy in the
   *  session's own room: one list should announce one current item. */
  isCopy?: boolean;
  /** An ACTIVE NOW copy: shows Put down (hides it from ACTIVE NOW for the rest of today). */
  canPutDown?: boolean;
  /** May be dragged into a room's frame (useSessionRoomDrop). */
  canDrag?: boolean;
  onSwitch: (id: string) => void;
  index: number;
  needsAttention?: boolean;
  /** Another computer's session (Dec 25 2026): the same card, but its buttons act there, only as that computer allows, and
   *  nothing is read from or written to this computer's stores by its id. */
  host?: CardHost;
}) {
  // The call's state for a screen reader (Dec 24 2026): the 📞 mark in the title is aria-hidden.
  const callId = useId();
  const ownCallText = useCardCallDescription(session);
  const callText = host ? null : ownCallText;
  // A compaction, or background shells still running, is busy whatever the status says, so it
  // shows over the P and the ✓ below.
  const busy = busyMark(session);
  // Stopped on the plan's usage limit (Nov 18 2026): the hourglass outranks the busy marks, the P and the ✓.
  const limited = isUsageLimited(session);
  // The P outranks background shells, not a compaction (Dec 2 2026): the reply is what is owed.
  const proceed = !limited && !session.asleepAt && proceedShown(session);
  const color = limited ? statusColor(LIMIT) : busy ? statusColor(busy) : STATUS_COLORS[session.status] ?? 'var(--text-dim)';
  const railStatus = session.asleepAt ? ASLEEP : limited ? LIMIT : busy ?? session.status;
  const statusTitle = session.asleepAt
    ? `${statusWords(ASLEEP)} — open to resume`
    : limited
      ? limitLabel(session.interruption)
      : busy
      ? statusWords(busy)
      : STATUS_LEGEND.find((s) => s.status === session.status)?.label ?? session.status;
  const title = session.title || session.projectName || '(untitled)';
  const cliMark = launcherForKind(detectAgentKind(session));
  const label = useLabelStore((s) => (host ? undefined : s.labels[session.sessionId]));
  const labelColor = useLabelStore((s) => s.labelColor);
  // Client queueStore is the source of truth for pending prompts — `session.queueCount`
  // is never synced from the client (the update_queue_count WS message is unused).
  const ownQueueLen = useQueueStore((s) => (host ? 0 : s.queues.get(session.sessionId)?.length ?? 0));
  const queueLen = host ? host.queueCount : ownQueueLen;

  const handlePinClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (host) host.onPin?.();
    else useSessionStore.getState().togglePin(session.sessionId);
  }, [session.sessionId, host]);

  // The amber P sends "proceed" at once (Nov 17 2026), without switching cards. Its sender lives
  // with the prompt route's client in lib/chat, loaded on click to stay out of the entry chunk.
  const handlePutDownClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    useRecentPutDownStore.getState().putDownSession(session.sessionId);
  }, [session.sessionId]);

  // The panel's own session goes through the panel's confirm (it steps back to the session opened before);
  // any other card's through the per-session one, which leaves the panel where it is (KillConfirmModal).
  const handleKillClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (host) {
      host.onKill?.();
      return;
    }
    const ui = useUiStore.getState();
    if (isCurrent) ui.openModal(KILL_MODAL_ID);
    else ui.openSessionKill(session.sessionId);
  }, [isCurrent, session.sessionId, host]);

  const handleProceedClick = useCallback((e: React.MouseEvent) => {
    // There the P only tells; where that computer allows it, a button of its own lies over it.
    if (host) return;
    e.stopPropagation();
    const sessionId = session.sessionId;
    void import('@/lib/chat/sendProceed').then(({ sendProceed }) => sendProceed(sessionId));
  }, [session.sessionId, host]);

  // ---- Inline rename state ----
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const inputRef = useRef<HTMLInputElement | null>(null);
  /** Pre-fill of the rename box — see headerEditFrom in SessionSwitcher. */
  const editFrom = useRef('');
  /** Was this card already the current one when the click sequence began?
   *  Its first click switches to it and the card now stays put (the current
   *  session is listed), so the second click's dblclick lands here: that
   *  double-click means "open", not "rename". */
  const currentAtPress = useRef(false);

  const beginEdit = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (!currentAtPress.current || (host && !host.onRename)) return;
    const initial = session.title || session.projectName || '';
    editFrom.current = initial.trim();
    setDraft(initial);
    setEditing(true);
  }, [session.title, session.projectName, host]);

  const commitEdit = useCallback(() => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== editFrom.current && trimmed !== session.title) {
      if (host) host.onRename?.(trimmed);
      else useSessionStore.getState().setSessionTitle(session.sessionId, trimmed);
    }
    setEditing(false);
  }, [draft, session.sessionId, session.title, host]);

  const cancelEdit = useCallback(() => {
    setEditing(false);
  }, []);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  // The rail runs down the left, so the peek opens beside it; the top strip's opens below.
  const peekPlacement = useUiStore((s) => (s.navPosition === 'left' && !s.maximized ? 'right' : 'bottom'));
  // The card glows while it finished unseen (green) or needs you (orange), and shakes as that begins, when its alert
  // level's card effect is on (lib/cardEffect.ts), until "Stop flashing" quiets it. Lite keeps the amber ring of a Loud session.
  const { outputs: alertOutputs } = useSessionAlert(session);
  const effectsOn = useCardEffectStore((s) => s.on);
  // Another computer's session has that computer's alert level, not that of a room here holding the same id.
  const stopped = useCardEffectStore((s) => stillStopped(s.stopped.get(session.sessionId), session));
  const alerting = !host && !stopped && isAlerting(session, { isCurrent, finishedUnseen: !!needsAttention, glow: cardEffectOf(session, alertOutputs, effectsOn, IS_LITE) !== 'off' });
  const shaking = useCardEffectStore((s) => !host && s.shaking.has(session.sessionId));

  // Hover peeks at the session (Oct 23 2026): its name, where it runs, your remark and
  // the last prompts you typed, in place of the native "title · project · status" title.
  // The prompts are whole (Oct 29), so the pointer may move in to scroll a long one.
  // List or Card in the rail (Dec 27 2026); null in the top bar, which always draws the small card.
  const cardMode = useUiStore((st) => st.cardDisplayMode);
  const rail = peekPlacement === 'right' ? cardMode : null;
  // An error ended the turn (lib/resumeWatchdog.ts). Its words, or a limit's, show in both looks.
  const fault = !busy && !limited && !session.asleepAt && session.status !== 'ended' && session.interruption?.kind !== 'usage_limit'
    ? session.interruption : null;
  const trouble = limited && !session.asleepAt ? statusTitle : fault ? `Stopped: ${faultLabel(fault.kind)}` : null;
  const summary = proceed ? statusWords(PROCEED)
    : trouble ?? (!busy && needsAttention ? 'Ready for review' : statusTitle);
  const proceedText = host ? 'Asks for “proceed”'
    : proceedTitle(session.pendingProceedAt, busy === BACKGROUND);
  const marks = (
    <>
      {/* The agent's mark (Claude, Codex, OpenCode, Antigravity), always first: on a compact card the marks form one column to scan. */}
      {cliMark && (
        <span className={styles.sessionTabCli} role="img" aria-label={cliMark.label} title={cliMark.label}>
          <cliMark.Icon size={11} />
        </span>
      )}
      {/* A central session (server/mcp): the star next, before the queue chip; the card's hover names its scope. */}
      {session.central && <CentralBadge central={session.central} bare className={styles.sessionTabCentral} />}
      {/* 📞 while this session owns a voice call (Dec 24 2026): in the title's line, so it covers no corner control. */}
      {!host && <SessionCallMark session={session} />}
      {session.isExternal && (
        <span
          className={styles.sessionTabExternalBadge}
          title="External session — running outside the dashboard (limited tracking)"
          aria-label="External session"
        >
          ⌁
        </span>
      )}
    </>
  );
  const queueBadge = queueLen > 0 && (
    <span
      className={styles.sessionTabQueueBadge}
      title={`${queueLen} prompt${queueLen === 1 ? '' : 's'} queued`}
      aria-label={`${queueLen} queued prompt${queueLen === 1 ? '' : 's'}`}
    >
      <QueueBadgeIcon />
      {queueLen}
    </span>
  );
  // A task a central handed this session that is not over (server/mcp): the task id alone.
  const workerBadge = !host && <WorkerBadge sessionId={session.sessionId} compact className={styles.sessionTabWorker} />;
  const labelDot = label && (
    <span
      className={styles.sessionTabLabelDot}
      style={{ background: labelColor(label), boxShadow: `0 0 4px ${labelColor(label)}` }}
      title={`Label: ${label}`}
      aria-label={`Label: ${label}`}
    />
  );
  const time = session.lastActivityAt > 0 && (
    <time className={styles.railTime}>
      {new Date(session.lastActivityAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
    </time>
  );
  const titleNode = editing ? (
    <input
      ref={inputRef}
      className={styles.sessionTabTitleInput}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={commitEdit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitEdit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelEdit();
        }
      }}
      aria-label="Session title"
      maxLength={200}
    />
  ) : (
    <div
      className={styles.sessionTabTitle}
      onDoubleClick={beginEdit}
      title={isCurrent && (!host || host.onRename) ? 'Double-click to rename' : undefined}
    >
      {rail === null && marks}
      {rail === null && queueBadge}
      {title}
    </div>
  );
  const card = (
    <Tooltip
      label={title}
      content={host ? host.peek : <SessionPromptPeek session={session} />}
      wide
      interactive
      delay={PEEK_HOVER_DELAY_MS}
      placement={peekPlacement}
      triggerClassName={styles.sessionTabTrigger}
    >
    <button
      className={`${styles.sessionTabCard} ${styles.sessionTabCardCompact}${rail === 'list' ? ` ${styles.railRow}` : rail === 'card' ? ` ${styles.railCard}` : ''}${isCurrent ? ` ${styles.sessionTabCardCurrent}` : ''}${alerting ? ` ${styles.sessionTabCardAlerting}` : ''}${shaking ? ` ${styles.sessionTabCardShaking}` : ''}`}
      data-alerting={alerting ? 'true' : undefined}
      data-alert-tone={alerting && !IS_LITE ? cardToneOf(session) : undefined}
      data-session-card={host ? undefined : session.sessionId}
      aria-current={isCurrent && !isCopy ? 'true' : undefined}
      data-status={session.status}
      onMouseDown={(e) => {
        if (e.detail === 1) currentAtPress.current = isCurrent;
      }}
      style={{ '--robot-color': color } as React.CSSProperties}
      onClick={() => onSwitch(session.sessionId)}
      // Into a room's frame (useSessionRoomDrop); off while renaming, when a drag selects text.
      draggable={canDrag && !editing}
      onDragStart={(e) => (host ? startRemoteSessionDrag(e, host.computerId, session.sessionId) : startSessionDrag(e, session.sessionId))}
      // Empty, not absent: without a title of its own the card shows its room's, project's or
      // frame's native title (the nearest ancestor's) over the peek.
      title=""
      type="button"
      aria-describedby={callText ? callId : undefined}
      aria-label={host ? `${title}, ${summary}, on ${host.computerName}` : undefined}
      data-testid={host ? `remote-${host.place}-${session.sessionId}` : undefined}
    >
      {callText && <span id={callId} hidden>{callText}</span>}
      {/* Top-right corner badge. When the session has just finished work it
          shows the green ✓ "completed" badge; otherwise it shows a distinct
          per-status glyph (approval "!", input "?", working spinner, etc.) so
          statuses are tellable apart by icon, not colour alone. */}
      {proceed ? (
        // Its last answer asks you to reply "proceed" (Oct 23 2026): outranks the ✓, and shows on
        // the current card too, since looking at it is not the reply.
        <span
          className={styles.sessionTabProceedBadge}
          onClick={handleProceedClick}
          data-testid="session-tab-proceed"
          role="img"
          aria-label={proceedText}
          title={proceedText}
        >
          <StatusGlyph status={PROCEED} />
        </span>
      ) : !busy && !limited && needsAttention ? (
        <span
          className={styles.sessionTabAttentionBadge}
          role="img"
          aria-label={fault ? `${trouble}. Completed — ready for review` : 'Completed — ready for review'}
          title="Completed — ready for review"
        >
          ✓
        </span>
      ) : (
        <span
          className={styles.sessionTabStatusBadge}
          role="img"
          aria-label={trouble ?? statusTitle}
          title={statusTitle}
        >
          <StatusGlyph status={railStatus} />
        </span>
      )}

      {rail === null && (
        <>
          {index > 0 && <span className={styles.sessionTabIndex}>{index}</span>}
          {titleNode}
          {roomPath && roomPathNode(roomPath, styles.sessionTabRoomPath, host?.pathNoun)}
          {workerBadge}
          {labelDot}
        </>
      )}
      {/* One line: number, marks, name, queue, time. The name gives way first, the time never. */}
      {rail === 'list' && (
        <>
          <div className={styles.railHead}>
            {index > 0 && <span className={`${styles.sessionTabIndex} ${styles.railIndex}`}>{index}</span>}
            {marks}
            {titleNode}
            {workerBadge}
            {labelDot}
            {queueBadge}
            {time}
          </div>
          {(trouble || roomPath) && (
            <div className={styles.railSummary}>
              {trouble && <span className={styles.railStatus} aria-hidden="true">{trouble}</span>}
              {roomPath && roomPathNode(roomPath, styles.railRoom, host?.pathNoun)}
            </div>
          )}
        </>
      )}
      {/* Two lines: the name, then number, marks, status, queue, time. */}
      {rail === 'card' && (
        <>
          <div className={styles.railHead}>{titleNode}</div>
          <div className={styles.railSummary}>
            {index > 0 && <span className={styles.sessionTabIndex}>{index}</span>}
            {marks}
            {/* The badge carries the status's name; these words are for the eye. */}
            <span className={styles.railStatus} aria-hidden="true">{summary}</span>
            {roomPath && roomPathNode(roomPath, styles.railRoom, host?.pathNoun)}
            {workerBadge}
            {labelDot}
            {queueBadge}
            {time}
          </div>
        </>
      )}
    </button>
    </Tooltip>
  );
  // Kill (Dec 15 2026): moved here from the title's icon row, on every card that still runs.
  const canKill = host ? !!host.onKill : session.status !== 'ended';
  const canPin = !host || !!host.onPin;
  // Another computer's card names itself and its computer: the same name may be on a card of this one.
  const pinLabel = host ? `${session.pinned ? 'Unpin' : 'Pin'} ${title} on ${host.computerName}` : session.pinned ? 'Unpin session' : 'Pin session';
  const killLabel = host ? `Kill ${title} on ${host.computerName}` : tooltips.ctrlKill.label;

  // ACTIVE NOW's Put down (Nov 24 2026) and Kill: their own buttons BESIDE the card's, never inside it (a button may not
  // hold a button, and the card's peek would open over this hint). The host is the card's box: absolute, so showing
  // a control on hover or focus moves nothing in the row before a click lands.
  return (
    <div className={`${styles.sessionTabPutDownHost}${isCurrent ? ` ${styles.sessionTabHostCurrent}` : ''}${canPutDown ? ` ${styles.sessionTabHostPutDown}` : ''}`}>
      {card}
      {proceed && host?.onProceed && (
        <button
          type="button"
          className={styles.sessionTabProceedHit}
          onClick={(e) => { e.stopPropagation(); host.onProceed?.(); }}
          title={`Send “proceed” to ${title} on ${host.computerName}`}
          aria-label={`Proceed ${title} on ${host.computerName}`}
        />
      )}
      {canPin && <Tooltip label={pinLabel} placement="top" triggerClassName={styles.sessionTabPinSlot}>
        <button type="button" aria-label={pinLabel} aria-pressed={!!session.pinned}
          className={`${styles.sessionTabPin}${session.pinned ? ` ${styles.pinned}` : ''}`}
          onClick={handlePinClick}>
          <PinIcon filled={!!session.pinned} />
        </button>
      </Tooltip>}
      {canPutDown && (
        <Tooltip {...tooltips.recentPutDown} placement="top" triggerClassName={styles.sessionTabPutDownSlot}>
          <button
            type="button"
            className={styles.sessionTabPutDown}
            onClick={handlePutDownClick}
            aria-label="Put down from Active now for today"
          >
            <PutDownIcon />
          </button>
        </Tooltip>
      )}
      {canKill && (
        <Tooltip {...(host ? { label: `${killLabel}…` } : tooltips.ctrlKill)} placement="top" triggerClassName={styles.sessionTabKillSlot}>
          <button
            type="button"
            className={styles.sessionTabKill}
            onClick={handleKillClick}
            // Not the title in the name: a card is found by its title, and this button sits right after it.
            aria-label={killLabel}
            data-testid="session-tab-kill"
            data-session-id={session.sessionId}
          >
            <SkullIcon />
          </button>
        </Tooltip>
      )}
    </div>
  );
}
