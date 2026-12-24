/**
 * QueueScreen — the Queue tab's root (AASC-47, design §5.7): every session's
 * queue in one list.
 *
 *   Queue                                          ＋
 *   ⓘ Your Mac sends queued prompts                       who fires them, always
 *     AASC is open on your Mac (MacBook).
 *   AGENT-MANAGER-2 · 3                              ›    → this session's queue
 *   Auto-send on · Auto-Enter on
 *   │ ≡  1  Run the tests again            ⚡ │      hold ≡ to reorder; ⚡ send now
 *   │ ≡  2  Then update the docs  [Send again] │      tap = the full edit form
 *   │       Typed, but Claude hasn’t taken it  │      how its last try went
 *
 * Swipe a row for Move and Delete (Delete confirms); hold it for the same plus
 * Edit, Send now and Move up / down. The edit form is the session queue's own
 * (chains, loops, quiet hours, photos), full screen; the group header opens the
 * session's queue screen for adding prompts, automation switches and history.
 * The Mac, not this phone, sends queued prompts; ⚡ asks it to send one now
 * (lib/sendQueueItem.ts, the session queue's own rules).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type CSSProperties } from 'react';
import type { Session } from '@/types';
import { Banner, ConfirmSheet, ContextMenu, EmptyState, ListRow, ListSection, Screen, Sheet, SwipeRow } from '../kit';
import type { ContextMenuItem, SwipeAction } from '../kit';
import { ChevronRightIcon, QueueTabIcon } from '../kit/kitIcons';
import { PlusIcon } from '../phoneIcons';
import ConnectionBanner from './ConnectionBanner';
import QueueItemEditor, { type OpenQueueEdit } from '@/components/session/QueueItemEditor';
import QueueMoveSheet from '@/components/session/QueueMoveSheet';
import { DEFAULT_AUTOMATION, queueIdNow, useQueueStore, type QueueItem } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { useWsStore } from '@/stores/wsStore';
import { useOpenScreen } from '../app/listPane';
import { getClientId } from '@/lib/deviceIdentity';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { queueMoveTargets } from '@/lib/queueMoveTargets';
import { infoPath } from '@/lib/chat/phoneRoutes';
import { automationWords, dropIndex, itemSummary, moveId, promptLine, queueGroups, senderLine, waitingBlocker, type QueueGroup } from '@/lib/chat/queueTabModel';
import { agentName } from '@/lib/cliDetect';
import { isSending, needsPerson } from '@/lib/queueStep';
import { queueItemStatus, sendLabel, sendPlan, sendQueueItem } from '@/lib/sendQueueItem';
import { asShown, useQueueAskStore } from '@/stores/queueAskStore';
import { showToast } from '@/components/ui/ToastContainer';
import PromptTokens, { PromptSkillChips } from '@/components/ui/PromptTokens';
import { useRowFocus } from '@/hooks/useRowFocus';
import { useTextClipped } from '@/hooks/useTextClipped';
import { AutoEnterIcon, AutoSendIcon, QueueGripIcon } from '@/components/ui/icons';
import styles from '@/styles/modules/mobile/PhoneQueue.module.css';

/** A finger held this long on ≡ picks the row up; moving first cancels. */
export const REORDER_HOLD_MS = 250;
const HOLD_SLOP_PX = 10;
const FIT = ['fit'] as const;

/** What the list draws while a row is held: where it is, and where it would land. */
interface Drag {
  sessionId: string;
  itemId: number;
  from: number;
  target: number;
  dy: number;
  /** The held row's height: the rows it passes step aside by this much. */
  rowH: number;
}

/** The hold in progress, kept off state: the geometry measured when it armed. */
interface Hold {
  x: number;
  y: number;
  pointer: number;
  timer: ReturnType<typeof setTimeout>;
  armed: boolean;
  /** Each row's vertical centre when the hold armed, in list order. */
  mids: number[];
  rowH: number;
  target: number;
}

function BoltIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
    </svg>
  );
}

interface RowProps {
  session: Session;
  item: QueueItem;
  index: number;
  count: number;
  drag: Drag | null;
  onEdit: (item: QueueItem) => void;
  onMove: (item: QueueItem) => void;
  onDelete: (item: QueueItem) => void;
  onReorder: (sessionId: string, from: number, to: number) => void;
  onDragChange: (drag: Drag | null) => void;
}

function QueueRow({ session, item, index, count, drag, onEdit, onMove, onDelete, onReorder, onDragChange }: RowProps) {
  const rowRef = useRef<HTMLLIElement>(null);
  const hold = useRef<Hold | null>(null);
  const n = index + 1;
  const line = promptLine(item);
  // The preview is the first line, clamped to two: a skill past the "…" or on a later
  // line ("… /raab") shows again under it, read from the whole prompt.
  const lineRef = useRef<HTMLSpanElement>(null);
  const lineClipped = useTextClipped(lineRef, line);
  const hidesText = lineClipped || item.text.replace(/\\n/g, '\n').trim() !== line;
  const summary = itemSummary(item);
  const sid = session.sessionId;
  const asked = useQueueAskStore((s) => s.asked);
  const shown = asShown(item, asked);
  const status = queueItemStatus(shown, agentName(session));
  // The pill says "Paused" on screen; the spoken name keeps it with the other words.
  const spoken = [summary, item.disabled ? 'paused' : '', status?.text].filter(Boolean).join(', ');
  // Every group has a prompt 1: the session's name keeps the spoken names apart.
  const whose = `prompt ${n} for ${sessionDisplayTitle(session)}`;

  // Where this row sits while another is being dragged past it.
  let offset = 0;
  const dragging = drag?.sessionId === sid && drag.itemId === item.id;
  if (drag && drag.sessionId === sid && !dragging) {
    if (drag.from < drag.target && index > drag.from && index <= drag.target) offset = -drag.rowH;
    if (drag.from > drag.target && index < drag.from && index >= drag.target) offset = drag.rowH;
  }

  // ⚡ says why nothing may be sent now, and a press says it too. A phone always presses Enter.
  const automation = useQueueStore((s) => s.automation.get(sid) ?? DEFAULT_AUTOMATION);
  const plan = sendPlan(item, automation, session);
  const sendBlocker = plan.kind === 'refuse' ? plan.reason : null;
  const sending = isSending(shown);
  const again = needsPerson(shown) ? sendLabel(shown, true) : null;
  const sendNow = () => {
    if (!sending) void sendQueueItem(session, item, { enter: true });
  };

  const endHold = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  };

  // A row that goes mid-hold (the Mac sent it) leaves no list shifted behind it.
  useEffect(() => () => {
    const h = hold.current;
    if (!h) return;
    clearTimeout(h.timer);
    if (h.armed) onDragChange(null);
  }, [onDragChange]);

  const onHandleDown = (e: PointerEvent<HTMLButtonElement>) => {
    // The handle is its own gesture: not the row's swipe, not its long-press menu.
    e.stopPropagation();
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* a pointer the browser no longer tracks: the moves still reach the handle */
    }
    const { clientX: x, clientY: y, pointerId } = e;
    hold.current = {
      x,
      y,
      pointer: pointerId,
      armed: false,
      mids: [],
      rowH: 0,
      target: index,
      timer: setTimeout(() => {
        const h = hold.current;
        if (!h) return;
        const row = rowRef.current;
        const rows = Array.from(row?.parentElement?.children ?? []);
        h.mids = rows.map((el) => {
          const r = el.getBoundingClientRect();
          return r.top + r.height / 2;
        });
        h.rowH = row?.getBoundingClientRect().height ?? 64;
        h.armed = true;
        navigator.vibrate?.(10);
        onDragChange({ sessionId: sid, itemId: item.id, from: index, target: index, dy: 0, rowH: h.rowH });
      }, REORDER_HOLD_MS),
    };
  };

  const onHandleMove = (e: PointerEvent<HTMLButtonElement>) => {
    const h = hold.current;
    if (!h || h.pointer !== e.pointerId) return;
    const dy = e.clientY - h.y;
    if (!h.armed) {
      if (Math.hypot(e.clientX - h.x, dy) > HOLD_SLOP_PX) endHold();
      return;
    }
    h.target = dropIndex(h.mids, index, dy);
    onDragChange({ sessionId: sid, itemId: item.id, from: index, target: h.target, dy, rowH: h.rowH });
  };

  const onHandleUp = (e: PointerEvent<HTMLButtonElement>) => {
    const h = hold.current;
    if (!h || h.pointer !== e.pointerId) return;
    const { armed, target } = h;
    endHold();
    if (!armed) return;
    onDragChange(null);
    if (e.type !== 'pointercancel' && target !== index) onReorder(sid, index, target);
  };

  const onHandleKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowUp' && index > 0) {
      e.preventDefault();
      onReorder(sid, index, index - 1);
    } else if (e.key === 'ArrowDown' && index < count - 1) {
      e.preventDefault();
      onReorder(sid, index, index + 1);
    }
  };

  // One being sent goes to this session's agent: it can be taken out, not handed on.
  const swipeActions: SwipeAction[] = [
    ...(sending ? [] : [{ id: 'move', label: 'Move', onAction: () => onMove(item) }]),
    { id: 'delete', label: 'Delete', tone: 'destructive', onAction: () => onDelete(item) },
  ];
  const menuItems: ContextMenuItem[] = [
    { id: 'edit', label: 'Edit', onSelect: () => onEdit(item) },
    { id: 'now', label: 'Send now', disabledReason: sending ? 'It is being sent.' : sendBlocker ?? undefined, onSelect: sendNow },
    { id: 'top', label: 'Move to top', disabledReason: index === 0 ? 'It is first already.' : undefined, onSelect: () => onReorder(sid, index, 0) },
    { id: 'up', label: 'Move up', disabledReason: index === 0 ? 'It is first already.' : undefined, onSelect: () => onReorder(sid, index, index - 1) },
    { id: 'down', label: 'Move down', disabledReason: index === count - 1 ? 'It is last already.' : undefined, onSelect: () => onReorder(sid, index, index + 1) },
    { id: 'move', label: 'Move to another session…', disabledReason: sending ? 'It is being sent.' : undefined, onSelect: () => onMove(item) },
    { id: 'delete', label: 'Delete…', destructive: true, onSelect: () => onDelete(item) },
  ];

  return (
    <li
      ref={rowRef}
      className={styles.item}
      data-dragging={dragging ? '' : undefined}
      data-reordering={drag?.sessionId === sid ? '' : undefined}
      data-shifted={offset !== 0 ? '' : undefined}
      style={{ '--drag-y': `${dragging ? drag!.dy : offset}px` } as CSSProperties}
      data-testid={`queue-row-${item.id}`}
      data-queue-item={item.id}
    >
      <SwipeRow actions={swipeActions}>
        <ContextMenu items={menuItems} label={`Actions for ${whose}`}>
          <div className={styles.row} data-disabled={item.disabled ? '' : undefined}>
            <button
              type="button"
              className={styles.handle}
              aria-label={`Reorder ${whose}: hold and drag, or use the up and down arrow keys`}
              onPointerDown={onHandleDown}
              onPointerMove={onHandleMove}
              onPointerUp={onHandleUp}
              onPointerCancel={onHandleUp}
              onKeyDown={onHandleKey}
              onContextMenu={(e) => {
                // A held grip is a drag: not the row's long-press menu (Android fires contextmenu on a hold).
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <QueueGripIcon />
            </button>
            <button type="button" className={styles.main} onClick={() => onEdit(item)} aria-label={`${whose[0].toUpperCase()}${whose.slice(1)}: ${line}${spoken ? `, ${spoken}` : ''}. Edit`}>
              <span className={styles.num} aria-hidden="true">{n}</span>
              <span className={styles.text}>
                <span ref={lineRef} className={styles.line}><PromptTokens text={line} sessionId={item.sessionId} /></span>
                {hidesText && <PromptSkillChips text={item.text} sessionId={item.sessionId} />}
                {(item.disabled || summary) && (
                  // The session queue's meta line: its Paused pill, then the item's words.
                  <span className={styles.meta}>
                    {item.disabled && <span className={styles.paused}>Paused</span>}
                    {summary && <span className={styles.summary}>{summary}</span>}
                  </span>
                )}
                {status && <span className={styles.status} data-tone={status.tone}>{status.text}</span>}
              </span>
            </button>
            <button
              type="button"
              className={again ? styles.again : styles.now}
              onClick={sendNow}
              aria-label={`${again ? `${again}: ${whose}` : `Send ${whose} now`}${sendBlocker ? `: ${sendBlocker}` : ''}`}
              aria-disabled={sendBlocker || sending ? true : undefined}
              aria-busy={sending || undefined}
            >
              {again ? <span>{again}</span> : <BoltIcon />}
            </button>
          </div>
        </ContextMenu>
      </SwipeRow>
      <span className={styles.srOnly} aria-live="polite">{status ? `${sessionDisplayTitle(session)}: ${status.text}` : ''}</span>
    </li>
  );
}

function GroupHeader({ group, onOpen }: { group: QueueGroup; onOpen: () => void }) {
  const automation = useQueueStore((s) => s.automation.get(group.session.sessionId) ?? DEFAULT_AUTOMATION);
  const title = sessionDisplayTitle(group.session);
  const waiting = waitingBlocker(group.session);
  const state = waiting
    ? `Waiting for you: ${waiting.charAt(0).toLowerCase()}${waiting.slice(1).replace(/\.$/, '')}`
    : automationWords(automation);
  return (
    <button type="button" className={styles.groupHeader} onClick={onOpen} aria-label={`${title}, ${group.items.length} queued, ${state}. Open its queue`}>
      <span className={styles.groupText}>
        <span className={styles.groupTitle}>{title} · {group.items.length}</span>
        <span className={styles.groupState} data-paused={automation.paused || waiting ? '' : undefined}>
          {automation.paused || waiting ? state : (
            // Words with the session queue's glyphs, in its order: they are its two switches'
            // states, not switches (this header opens that queue, where they live).
            <>
              <span className={styles.auto} data-on={automation.autoEnter ? '' : undefined}>
                <AutoEnterIcon />
                Auto-Enter {automation.autoEnter ? 'on' : 'off'}
              </span>
              <span className={styles.auto} data-on={automation.autoSend ? '' : undefined}>
                <span className={styles.autoDot} aria-hidden="true">·</span>
                <AutoSendIcon />
                Auto-send {automation.autoSend ? 'on' : 'off'}
              </span>
            </>
          )}
        </span>
      </span>
      <ChevronRightIcon />
    </button>
  );
}

export default function QueueScreen() {
  const snapshotReceived = useWsStore((s) => s.snapshotReceived);
  const connected = useWsStore((s) => s.connected);
  const queues = useQueueStore((s) => s.queues);
  const sessions = useSessionStore((s) => s.sessions);
  const received = usePresenceStore((s) => s.received);
  const workspaceWriter = usePresenceStore((s) => s.workspaceWriter);
  const devices = usePresenceStore((s) => s.devices);
  // In the iPad's split view the list opens into the right pane (listPane.ts).
  const push = useOpenScreen();
  const reorder = useQueueStore((s) => s.reorder);
  const remove = useQueueStore((s) => s.remove);
  const moveToSession = useQueueStore((s) => s.moveToSession);

  const groups = useMemo(() => queueGroups(queues, sessions), [queues, sessions]);
  const sender = useMemo(() => senderLine({ received, workspaceWriter, devices }, getClientId()), [received, workspaceWriter, devices]);

  // ⚡ takes a prompt off its list; the keyboard's place stays.
  const rowFocus = useRowFocus();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [editing, setEditing] = useState<OpenQueueEdit | null>(null);
  const [moving, setMoving] = useState<QueueItem | null>(null);
  const [deleting, setDeleting] = useState<QueueItem | null>(null);
  const [picking, setPicking] = useState(false);
  const closeMove = useCallback(() => setMoving(null), []);
  const cancelDelete = useCallback(() => setDeleting(null), []);
  const closePicker = useCallback(() => setPicking(false), []);

  // A held row the Mac took away (sent, moved, deleted elsewhere) ends the drag.
  const activeDrag = drag && groups.some((g) => g.session.sessionId === drag.sessionId && g.items.some((i) => i.id === drag.itemId))
    ? drag
    : null;

  const onReorder = useCallback((sessionId: string, from: number, to: number) => {
    const items = useQueueStore.getState().queues.get(sessionId) ?? [];
    const ids = [...items].sort((a, b) => a.position - b.position).map((i) => i.id);
    const next = moveId(ids, from, to);
    if (next.join() !== ids.join()) reorder(sessionId, next);
  }, [reorder]);

  const moveTargets = useMemo(
    () => (moving ? queueMoveTargets(sessions.values(), moving.sessionId) : []),
    [moving, sessions],
  );
  const liveSessions = useMemo(
    () => [...sessions.values()].filter((s) => s.status !== 'ended' && !s.isFloating).sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)),
    [sessions],
  );

  const actions = (
    <button type="button" className={styles.navAction} onClick={() => setPicking(true)} aria-label="Queue a prompt" aria-haspopup="dialog">
      <PlusIcon />
    </button>
  );

  return (
    <Screen title="Queue" banner={<ConnectionBanner />} actions={actions} testId="phone-queue">
      <div className={styles.sender}>
        <Banner tone={sender.tone === 'ok' ? 'info' : 'warning'} title={sender.title}>{sender.detail}</Banner>
      </div>
      {groups.length === 0 && !snapshotReceived ? (
        // Before the Mac's first snapshot an empty queue means "not loaded", not "nothing queued".
        <EmptyState live title={connected ? 'Loading the queue…' : 'Connecting to your Mac…'} />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={<QueueTabIcon />}
          title="Nothing queued"
          message="Queue a prompt for a session and your Mac sends it when the session is free."
        />
      ) : <div {...rowFocus}>{groups.map((group) => (
        <ListSection
          key={group.session.sessionId}
          header={<GroupHeader group={group} onOpen={() => push(infoPath(group.session.sessionId, 'queue'))} />}
          className={styles.group}
        >
          {group.items.map((item, index) => (
            <QueueRow
              key={item.id}
              session={group.session}
              item={item}
              index={index}
              count={group.items.length}
              drag={activeDrag}
              onEdit={(it) => setEditing({ sessionId: group.session.sessionId, item: it })}
              onMove={setMoving}
              onDelete={setDeleting}
              onReorder={onReorder}
              onDragChange={setDrag}
            />
          ))}
        </ListSection>
      ))}</div>}

      {editing && sessions.has(queueIdNow(editing.sessionId)) && (
        <QueueItemEditor {...editing} onClose={() => setEditing(null)} />
      )}
      <QueueMoveSheet
        open={moving !== null}
        targets={moveTargets}
        onSelect={(to) => {
          if (moving) {
            const moved = moveToSession([moving.id], queueIdNow(moving.sessionId), to).length > 0;
            showToast(moved ? 'Prompt moved' : 'Not moved: this prompt is being sent', moved ? 'info' : 'warning');
          }
          setMoving(null);
        }}
        onClose={closeMove}
      />
      <ConfirmSheet
        open={deleting !== null}
        title="Delete this prompt?"
        message={deleting ? `“${promptLine(deleting)}” leaves this session’s queue on every device.` : ''}
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          if (deleting) remove(deleting.sessionId, deleting.id);
          setDeleting(null);
        }}
        onCancel={cancelDelete}
      />
      <Sheet open={picking} onClose={closePicker} title="Queue a prompt for…" detents={FIT} testId="queue-pick-session">
        {liveSessions.length === 0 ? (
          <EmptyState title="No live sessions" message="Start a session first, then queue prompts for it." />
        ) : (
          <ListSection label="Sessions" footer="Its queue opens, with the box to add a prompt.">
            {liveSessions.map((s) => (
              <ListRow
                key={s.sessionId}
                title={sessionDisplayTitle(s)}
                subtitle={s.projectName}
                chevron
                onClick={() => {
                  setPicking(false);
                  push(infoPath(s.sessionId, 'queue'));
                }}
              />
            ))}
          </ListSection>
        )}
      </Sheet>
    </Screen>
  );
}
