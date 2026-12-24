import { IS_LITE_CLIENT } from '@/lib/liteClient';
import IconButton from '@/components/ui/IconButton';
import TextArea from '@/components/ui/TextArea';
import { ResumeIcon, MoveRoomUpIcon, MoveRoomDownIcon } from '@/components/ui/icons';
import lite from '@/styles/modules/LiteClient.module.css';
/**
 * QueueTab - Per-session prompt queue management.
 * Features: compose + add, reorder (drag), edit, delete, send, move to another
 * session, auto-send on "waiting" status. The Mac does the sending (queueSend.ts);
 * a row says how it went (QueueItemActions).
 * Uses Terminal.module.css queue styles.
 *
 * EDIT opens `QueueItemEditModal` for EVERY item type — the same editor the
 * history sheet's Edit button opens. There is deliberately no lightweight
 * in-row textarea any more: squeezed between the position number and the action
 * group it rendered as a sliver, and its autocomplete dropdown was clipped by
 * `.queueBody`'s 250px scroll box. One editor, one behaviour, everywhere.
 */
import { useState, useCallback, useEffect, useMemo, useRef, lazy, Suspense, type CSSProperties } from 'react';
import {
  useQueueStore,
  DEFAULT_AUTOMATION,
  DEFAULT_COMPOSE_DRAFT,
  queueIdNow,
  type QueueItem,
  type QueueImageAttachment,
  type QueueItemType,
} from '@/stores/queueStore';
import { applyTypeDefaults, itemType, queueHoldReason } from '@/lib/queueScheduler';
import { IS_LITE } from '@/lib/edition';
import { agentName, detectCli } from '@/lib/cliDetect';
import { LEFT_QUEUE_WORDS, saveQueueEdit } from '@/lib/queueEdit';
import { refusalWords } from '@/lib/queueSend';
import { isSending } from '@/lib/queueStep';
import { isAsking, queueItemStatus, sendQueueItem, type QueueItemStatus, type SendTarget } from '@/lib/sendQueueItem';
import { insertAtCaret, takeTerminalInput } from '@/lib/takeTerminalInput';
import { useNow } from '@/hooks/useNow';
import { useRowFocus } from '@/hooks/useRowFocus';
import { useTerminalDraft } from '@/hooks/useTerminalDraft';
import { asShown, useQueueAskStore } from '@/stores/queueAskStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useQueueStripCollapsed } from '@/hooks/useQueueStripCollapsed';
import { useUiStore } from '@/stores/uiStore';
import { useIsStartReleased } from '@/stores/startReleaseStore';
import QueueHoldBanner from './QueueHoldBanner';
import QueueWaitNote from './QueueWaitNote';
import { useQueueHistoryStore } from '@/stores/queueHistoryStore';
import { usePromptSnippetStore } from '@/stores/promptSnippetStore';
import { showToast } from '@/components/ui/ToastContainer';
import { addImagesToPrompt } from '@/lib/queueImageLimits';
import Tooltip from '@/components/ui/Tooltip';
import DetachIcon from '@/components/ui/DetachIcon';
import { tooltips } from '@/lib/tooltips';
import { openQueuePopout, queuePopoutTitle } from '@/lib/queuePopout';
import { useIsMobile } from '@/lib/platform';
import AutocompleteTextarea from '@/components/ui/AutocompleteTextarea';
import PromptSnippetPicker, {
  BookmarkIcon,
  BookmarkStackIcon,
  SNIPPET_TRIGGER_ATTR,
} from './PromptSnippetPicker';
import { appendSnippet } from '@/lib/promptSnippetInsert';
import { useQueueDragReorder } from '@/hooks/useQueueDragReorder';
import type { DragRect } from '@/lib/queueDragReorder';
import QueueItemEditModal from './QueueItemEditModal';
import QueueItemEditor, { type OpenQueueEdit } from './QueueItemEditor';
import QueueItemActions from './QueueItemActions';
import QueueItemMeta from './QueueItemMeta';
import QueueStatusRow from './QueueStatusRow';
import QueueMovePicker from './QueueMovePicker';
import { queueMoveTargets } from '@/lib/queueMoveTargets';
import QueueItemText from './QueueItemText';
import QueueHistorySheet from './QueueHistorySheet';
import LoopExcludeWindowsModal from './LoopExcludeWindowsModal';
import BottomSheet, { ConfirmSheet } from '@/components/ui/BottomSheet';
import Button from '@/components/ui/Button';
import type { MenuSection } from '@/components/ui/Menu';
import { AutoEnterIcon, AutoSendIcon, CheckIcon, MergeIcon, PauseIcon, QueueGripIcon, SelectItemsIcon, StarIcon } from '@/components/ui/icons';
import { mergeQueueDraft, unmergeableReason } from '@/lib/queueMergeDraft';
import QueueTypeLabel from './QueueTypeLabel';
import ImagePreview from '@/components/ui/ImagePreview';
import ViewModeSwitch from '@/components/ui/ViewModeSwitch';
import styles from '@/styles/modules/Terminal.module.css';
import phoneStyles from '@/styles/modules/QueuePhone.module.css';

// A phone's suggestion bar, photo buttons and move sheet (AASC-18/20) load on a
// phone only (AASC-31).
const PhoneSuggestionBar = lazy(() => import('@/components/mobile/PhoneSuggestionBar'));
const QueuePhotoButtons = lazy(() => import('@/components/mobile/QueuePhotoButtons'));
const QueueDictation = lazy(() => import('@/components/mobile/QueueDictation'));
const QueueMoveSheet = lazy(() => import('./QueueMoveSheet'));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let nextLocalId = Date.now();
function localId(): number {
  return nextLocalId++;
}

/** How often the hold notice looks at the time: a hold ends by itself after half an hour of silence. */
const HOLD_TICK_MS = 30_000;

/** Stable empty array — prevents useSyncExternalStore infinite loop from `?? []` */
const EMPTY_QUEUE: QueueItem[] = [];

/** A prompt as a sheet quotes it: the first line-ish, so the user knows which one. */
const PREVIEW_CHARS = 160;
function promptPreview(item: QueueItem): string {
  const text = item.text.trim();
  if (!text) return item.images?.length ? `${item.images.length} image${item.images.length === 1 ? '' : 's'}` : '(empty prompt)';
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
}

/** The drag grip. The whole row or card is the press target (useQueueDragReorder);
 *  the grip only shows that it can be dragged. One copy for the List row and the
 *  Card header (Oct 22 2026: cards had none), so the two never differ. */
function QueueDragGrip() {
  return (
    <span
      className={styles.queueDragHandle}
      title="Drag to reorder (press and hold on touch)"
      aria-hidden="true"
    >
      <QueueGripIcon />
    </span>
  );
}

/** Arrow into a tray: take the text out of Claude's input box into this one. */
function TakeInputIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3v12" />
      <path d="M7 10l5 5 5-5" />
      <path d="M4 17v3h16v-3" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface QueueTabProps {
  sessionId: string;
  sessionStatus: string;
  terminalId?: string | null;
  /** Send a WS message to update queue count on the server */
  onQueueCountChange?: (sessionId: string, count: number) => void;
  /** Fill the height the parent gives: the area under the terminal, the pop-out, the
   *  phone's Info → Queue. Unset keeps the compact size. See `.queuePanelFull` in
   *  Terminal.module.css. */
  fullHeight?: boolean;
  /** This is the copy rendered INSIDE the queue's own pop-out window
   *  (`PopoutQueueView`). Three differences from a docked panel: no float button
   *  (it already is one); always expanded, because the stored collapse flag is
   *  shared by every window of the app and a pop-out must neither inherit nor
   *  rewrite the docked strip's; and an inert header for the same reason. */
  floating?: boolean;
}

export default function QueueTab({
  sessionId,
  sessionStatus,
  terminalId,
  onQueueCountChange,
  fullHeight,
  floating = false,
}: QueueTabProps) {
  const items = useQueueStore((s) => s.queues.get(sessionId) ?? EMPTY_QUEUE);
  const activeCount = items.filter((it) => !it.disabled).length;
  const add = useQueueStore((s) => s.add);
  const remove = useQueueStore((s) => s.remove);
  const reorder = useQueueStore((s) => s.reorder);
  const moveToSession = useQueueStore((s) => s.moveToSession);
  const updateItem = useQueueStore((s) => s.updateItem);
  const mergeItems = useQueueStore((s) => s.mergeItems);
  /** Automation config for this session. Falls back to a frozen sentinel so
   *  the selector returns a stable reference and doesn't trigger a
   *  re-render loop when no entry exists yet (default state for most
   *  sessions). */
  const automationConfig = useQueueStore((s) => s.automation.get(sessionId) ?? DEFAULT_AUTOMATION);
  const setLoopExcludeWindows = useQueueStore((s) => s.setLoopExcludeWindows);
  /** List (rows, drag-to-reorder) vs Card (wrapping grid) layout. Persisted —
   *  see queueViewMode's doc comment in uiStore.ts. */
  const queueViewMode = useUiStore((s) => s.queueViewMode);
  const setQueueViewMode = useUiStore((s) => s.setQueueViewMode);
  /** Open state for the session-level quiet-hours sheet. */
  const [quietHoursOpen, setQuietHoursOpen] = useState(false);
  /** Open state for the global queue-history sheet. */
  const [historyOpen, setHistoryOpen] = useState(false);
  const sessions = useSessionStore((s) => s.sessions);
  const currentSession = sessions.get(sessionId);
  const currentSessionTitle = currentSession?.title ?? '';
  const currentProjectPath = currentSession?.projectPath ?? null;
  // Same rule the scheduler applies (useGlobalQueueScheduler), so the notice
  // can never claim a hold the scheduler is not enforcing, or vice versa.
  const startReleased = useIsStartReleased(currentSession);
  const now = useNow(HOLD_TICK_MS);
  const queueHold = currentSession ? queueHoldReason({ ...currentSession, startReleased }, now) : null;
  const runningSubagents = currentSession?.subagentCount ?? 0;
  const runningBackground = currentSession?.backgroundTaskCount ?? 0;

  const historyEntries = useQueueHistoryStore((s) => s.entries);
  const historyCount = historyEntries.length;
  const saveToHistory = useQueueHistoryStore((s) => s.saveItem);
  const removeFromHistory = useQueueHistoryStore((s) => s.removeEntry);

  const handleToggleEnabled = useCallback(
    (item: QueueItem) => {
      const nowDisabled = !item.disabled;
      const patch: Partial<QueueItem> = {
        disabled: nowDisabled ? true : undefined,
      };
      // Re-enabling a loop: reset nextFireAt so it waits a full interval
      // before firing (otherwise a frozen-in-the-past nextFireAt would
      // immediately trigger on the next scheduler tick).
      if (!nowDisabled && itemType(item) === 'loop' && item.intervalMs) {
        patch.nextFireAt = Date.now() + item.intervalMs;
      }
      updateItem(sessionId, item.id, patch);
      showToast(nowDisabled ? 'Item paused' : 'Item enabled', 'info', 1200);
    },
    [updateItem, sessionId],
  );

  const handleToggleFavorite = useCallback(
    async (item: QueueItem) => {
      if (item.historyId != null) {
        // Unfavorite — silent toggle, clear the marker on the live item too.
        await removeFromHistory(item.historyId);
        updateItem(sessionId, item.id, { historyId: undefined });
        showToast('Removed from history', 'info', 1200);
      } else {
        const newId = await saveToHistory(item, {
          sessionId,
          sessionTitle: currentSessionTitle,
        });
        updateItem(sessionId, item.id, { historyId: newId });
        showToast('Saved to history', 'info', 1200);
      }
    },
    [removeFromHistory, saveToHistory, updateItem, sessionId, currentSessionTitle],
  );

  // ---- Compose draft (per-session, NOT per-component) ----
  //
  // Session-scoped in queueStore rather than local useState: `QueueTab` mounts
  // TWICE simultaneously for the same session (the always-on strip in
  // DetailPanel + the dedicated Queue tab — see the automationConfig comment
  // below), and neither `<QueueTab>` render call site keys the component by
  // sessionId, so switching the visible session does NOT unmount/remount it —
  // React just updates the sessionId prop on the same instance. Local state
  // would therefore survive the switch and leak into whatever session you
  // switched TO, which is exactly the reported bug: an unfinished draft for
  // session A showing up in session B's (previously empty) queue box.
  //
  // Storing it in the store instead — keyed by sessionId, mirroring
  // `automation` below — makes each session's draft genuinely independent AND
  // gives session A's draft back when you switch away and back, which a bare
  // `key={sessionId}` remount could not do (that would reset EVERY session's
  // draft on every switch, including the one you're returning to).
  //
  // The six `composeXxx` / `setComposeXxx` names below are kept exactly as
  // they were as local state, so every existing read/write site further down
  // this file needed zero changes — only their SOURCE moved.
  const composeDraft = useQueueStore((s) => s.composeDrafts.get(sessionId) ?? DEFAULT_COMPOSE_DRAFT);
  const setComposeDraftPatch = useQueueStore((s) => s.setComposeDraft);
  const { text: composeText, images: composeImages, type: composeType,
    intervalValue: composeIntervalValue, intervalUnit: composeIntervalUnit,
    runAt: composeRunAt } = composeDraft;
  // Accepts a functional updater as well as a plain value — the useState
  // setters this replaced supported both forms, and one real call site (the
  // saved-prompt picker's onInsert, which appends onto whatever is already
  // typed) genuinely needs the previous value rather than a value closed over
  // at render time. TypeScript caught this: a text-only version compiled
  // clean until this exact call site, which fails type-checking with the
  // function passed where a string was expected — proof the stricter
  // signature is pulling its weight, not just ceremony.
  const setComposeText = useCallback(
    (updater: string | ((prev: string) => string)) => {
      const prev = composeDraft.text;
      const text = typeof updater === 'function' ? updater(prev) : updater;
      setComposeDraftPatch(sessionId, { text });
    },
    [sessionId, setComposeDraftPatch, composeDraft.text],
  );
  // The compose or queued-item thumbnail opened full size, if any.
  const [previewImage, setPreviewImage] = useState<QueueImageAttachment | null>(null);
  const closePreview = useCallback(() => setPreviewImage(null), []);
  const setComposeImages = useCallback(
    (updater: QueueImageAttachment[] | ((prev: QueueImageAttachment[]) => QueueImageAttachment[])) => {
      const prev = composeDraft.images;
      const images = typeof updater === 'function' ? updater(prev) : updater;
      setComposeDraftPatch(sessionId, { images });
    },
    [sessionId, setComposeDraftPatch, composeDraft.images],
  );
  const setComposeType = useCallback(
    (type: QueueItemType) => setComposeDraftPatch(sessionId, { type }),
    [sessionId, setComposeDraftPatch],
  );
  const setComposeIntervalValue = useCallback(
    (intervalValue: number) => setComposeDraftPatch(sessionId, { intervalValue }),
    [sessionId, setComposeDraftPatch],
  );
  const setComposeIntervalUnit = useCallback(
    (intervalUnit: 'sec' | 'min' | 'hour') => setComposeDraftPatch(sessionId, { intervalUnit }),
    [sessionId, setComposeDraftPatch],
  );
  const setComposeRunAt = useCallback(
    (runAt: string) => setComposeDraftPatch(sessionId, { runAt }),
    [sessionId, setComposeDraftPatch],
  );
  const imageInputRef = useRef<HTMLInputElement>(null);
  // A phone's compose box, for the suggestion bar (AASC-20).
  const [composeTextarea, setComposeTextarea] = useState<HTMLTextAreaElement | null>(null);
  /** A take from Claude's input box is in flight. */
  const [takingInput, setTakingInput] = useState(false);
  /** The item open in the edit modal. EDIT on any row (once / loop / schedule)
   *  sets this — there is no separate inline-edit mode. */
  const [openEdit, setOpenEdit] = useState<OpenQueueEdit | null>(null);
  // Select → Merge (Dec 14 2026, queueMergeDraft.ts): choose prompts, review one merged draft, save it in their place.
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => new Set());
  // `sources` and `sessionId` are the draft's own: saving re-checks those items, in that session (Dec 14 2026).
  const [mergeDraft, setMergeDraft] = useState<{ ids: number[]; sources: QueueItem[]; sessionId: string; item: QueueItem } | null>(null);
  /** The compose row's "saved prompts" trigger, while its picker is open. */
  const [snippetAnchor, setSnippetAnchor] = useState<HTMLElement | null>(null);
  // Shared, not local: DetailPanel sizes the strip's row from it (collapsed, the
  // terminal gets the height) and both docked mounts must agree.
  const [dockedCollapsed, setDockedCollapsed] = useQueueStripCollapsed(sessionId);
  const isMobile = useIsMobile() && !IS_LITE_CLIENT;
  /** The Lite Client's own form, inside the list. */
  const [editing, setEditing] = useState<(OpenQueueEdit & { text: string }) | null>(null);
  // Claude's suggested next prompt (server/promptSuggestionCapture.ts): the empty box's placeholder,
  // and Tab takes it. Desktop only; a phone has its Composer's "Use suggestion" (and no Tab).
  const suggestion = !isMobile && composeText === '' ? currentSession?.promptSuggestion?.text ?? null : null;
  // The float window is the whole window: collapsing it would leave a bare header.
  // On a phone the QUEUE tab is the queue's only home (no strip under the
  // terminal, AASC-18), so it is never folded either — the stored flag belongs
  // to the docked strip of a desktop window.
  const fixedOpen = floating || isMobile;
  const collapsed = fixedOpen ? false : dockedCollapsed;
  /** A float is a desktop-window workflow: not offered inside the float itself, nor on a phone. */
  const canFloat = !IS_LITE && !floating && !isMobile;
  /**
   * "Take the text from Claude's input box" (Nov 13 2026): the user dictates into Claude with its
   * own hold-Space voice (or types there), and this moves the text here to check and ADD. Claude
   * cards with a terminal only; desktop Full and phones (Dec 24 2026). Desktop Lite has not opted in.
   */
  const canTakeInput = (!IS_LITE || isMobile) && !!terminalId && !!currentSession && detectCli(currentSession) === 'claude';
  // Text the user typed in Claude's ❯ box (Dec 4 2026), offered while this box is focused and empty; Tab moves it
  // here with the take above. It wins over Claude's own suggested next prompt: it is what the user wrote.
  const terminalDraft = useTerminalDraft(canTakeInput && !isMobile ? terminalId ?? null : null, composeTextarea, composeText === '');
  // The session this tab shows now: the tab is reused across session switches, and a take can finish
  // after one.
  const shownSessionRef = useRef(sessionId);
  useEffect(() => {
    shownSessionRef.current = sessionId;
  }, [sessionId]);
  const handleTakeInput = useCallback(async () => {
    if (!terminalId || takingInput) return;
    // Captured at the click: the text belongs to this session's draft even if the user switches.
    const sid = sessionId;
    const tid = terminalId;
    setTakingInput(true);
    const out = await takeTerminalInput(tid);
    setTakingInput(false);
    const stillShown = shownSessionRef.current === sid;
    if (out.kind === 'empty') {
      if (stillShown) showToast(isMobile ? 'Claude’s input box is empty.' : "Claude's input box is empty. Hold Space in the terminal to dictate first.", 'info', 3000);
      return;
    }
    if (out.kind === 'error') {
      showToast(out.message, 'error', 5000);
      return;
    }
    // Read after the await: the user may have typed in the box meanwhile (the button keeps focus there).
    const latest = useQueueStore.getState().composeDrafts.get(sid)?.text ?? '';
    const caret = stillShown && composeTextarea && document.activeElement === composeTextarea ? composeTextarea.selectionStart : null;
    const next = insertAtCaret(latest, out.text, caret);
    setComposeDraftPatch(sid, { text: next.value });
    // Images AASC attached in the terminal ([Image #N] there) join this session's queue box, within its caps.
    if (out.images.length > 0) {
      const prevImages = useQueueStore.getState().composeDrafts.get(sid)?.images ?? [];
      const fit = addImagesToPrompt(prevImages, out.images);
      setComposeDraftPatch(sid, { images: fit.images });
      if (fit.message) showToast(fit.message, 'warning');
    }
    if (stillShown) {
      requestAnimationFrame(() => {
        if (!composeTextarea) return;
        composeTextarea.focus();
        composeTextarea.setSelectionRange(next.caret, next.caret);
      });
    }
    if (!out.cleared) {
      showToast("Moved to the queue box, but Claude's box still has text. Check it before you send there.", 'warning', 6000);
    }
  }, [sessionId, terminalId, takingInput, composeTextarea, setComposeDraftPatch, isMobile]);
  /** List and Card are a desktop density choice; a phone has one layout (list rows, actions always shown). */
  const viewMode = isMobile ? 'list' : queueViewMode;
  /** Phone: the row whose "More" sheet is open, and the row waiting on a delete confirmation. */
  const [moreItemId, setMoreItemId] = useState<number | null>(null);
  const [deleteItemId, setDeleteItemId] = useState<number | null>(null);
  /** Open this session's queue in its own window (see lib/queuePopout.ts). Once a
   *  window is up it shows the queue, so the docked panel folds to its header and
   *  gives its height back; both stay live views of one queue. Nothing folds when
   *  no window opened — the queue must not vanish behind the error toast. */
  const handleFloat = useCallback(async () => {
    const session = useSessionStore.getState().sessions.get(sessionId);
    const outcome = await openQueuePopout({ sessionId, label: queuePopoutTitle(session) });
    if (outcome === 'native' || outcome === 'browser') {
      setDockedCollapsed(true);
    } else if (outcome === 'blocked') {
      showToast('Pop-ups are blocked — allow them for this site to float the queue', 'error');
    } else if (outcome === 'unsupported') {
      showToast("Floating the queue isn't available in this app build — update the app", 'error');
    }
  }, [sessionId, setDockedCollapsed]);
  const collapseTip = collapsed ? tooltips.expandQueue : tooltips.collapseQueue;
  // Per-session auto-send / auto-enter. These live in THIS session's
  // QueueAutomationConfig (read above as `automationConfig`), so toggling them
  // affects only the current session. Both QueueTab mounts for a session AND
  // `useGlobalQueueScheduler` read the same store value, so the visible toggle
  // and the actual firing stay in lockstep.
  const autoSend = automationConfig.autoSend;
  const autoEnter = automationConfig.autoEnter;
  // In the phone app Auto-Enter is always on: no switch, and its own Send always
  // submits. The stored flag is left alone; it is the Mac's (its toggle and its
  // scheduler's sends), and a phone never flips it.
  const submitOnSend = isMobile || autoEnter;
  const setAutoSend = useQueueStore((s) => s.setAutoSend);
  const setAutoEnter = useQueueStore((s) => s.setAutoEnter);
  const [movingItemId, setMovingItemId] = useState<number | null>(null);
  /** The MOVE button the picker hangs off. The picker portals out to <body>, so
   *  it can no longer derive placement from its parent row — it needs the
   *  trigger element itself to measure against. */
  const [moveAnchor, setMoveAnchor] = useState<HTMLElement | null>(null);
  /** Items whose prompt is shown in full instead of the clipped preview. View
   *  state of THIS panel, not queue data: the same queue shown in the strip and in
   *  the QUEUE tab expands independently, nothing is stored, and ids are unique
   *  across sessions, so the set survives a session switch without leaking. */
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<number>>(() => new Set());
  const toggleExpanded = useCallback((id: number) => {
    setExpandedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // ---- Select → Merge ----
  // Selected prompts in queue order; an id whose item left the queue simply drops out.
  const selectedItems = useMemo(() => items.filter((it) => selectedIds.has(it.id)), [items, selectedIds]);
  const exitSelecting = useCallback(() => {
    setSelecting(false);
    setSelectedIds(new Set());
  }, []);
  const toggleSelected = useCallback((item: QueueItem) => {
    const reason = unmergeableReason(item);
    if (reason) {
      showToast(reason, 'info', 2200);
      return;
    }
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  }, []);
  const startMerge = useCallback(() => {
    const draft = mergeQueueDraft(selectedItems);
    if (!draft.ok) {
      showToast(draft.reason, 'warning', 3000);
      return;
    }
    setMergeDraft({
      ids: selectedItems.map((it) => it.id),
      sources: [...selectedItems],
      sessionId,
      item: { id: -1, sessionId, text: draft.text, images: draft.images, position: 0, createdAt: Date.now(), type: 'once' },
    });
  }, [selectedItems, sessionId]);
  useEffect(() => {
    if (!selecting || mergeDraft) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') exitSelecting();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting, mergeDraft, exitSelecting]);

  // ---- Snap composeType back to Once when Auto-send turns OFF ----
  // Loop/Schedule items can't fire without Auto-send. If the user toggles
  // Auto-send off while Loop or Schedule is selected, drop back to Once so
  // ADD doesn't quietly create dead items.
  useEffect(() => {
    if (!autoSend && composeType !== 'once') {
      setComposeType('once');
    }
  }, [autoSend, composeType, setComposeType]);

  // An open modal or picker belongs to the session it was opened from: gone with the session.
  const [shownFor, setShownFor] = useState(sessionId);
  if (shownFor !== sessionId) {
    setShownFor(sessionId);
    // Not when it is the same session under a new id (/clear): the form keeps what was typed.
    if (openEdit && queueIdNow(openEdit.sessionId) !== sessionId) setOpenEdit(null);
    setMovingItemId(null);
    setSnippetAnchor(null);
    setMoreItemId(null);
    setDeleteItemId(null);
  }

  // Notify parent of queue count changes
  useEffect(() => {
    onQueueCountChange?.(sessionId, items.length);
  }, [items.length, sessionId, onQueueCountChange]);

  // The actual 1s scheduler tick lives in `useGlobalQueueScheduler`
  // (mounted in App.tsx Dashboard) so it keeps evaluating background
  // sessions even when their QueueTab is unmounted. This tab only handles
  // UI, compose, and a person's Send (sendQueueItem).

  // Autocomplete (slash commands / @ files) is owned by <AutocompleteTextarea>;
  // both the compose row and every prompt textarea inside QueueItemEditModal
  // use the same component, so nothing autocomplete-related lives here anymore.

  // ---- Images for the compose box: picked, pasted or dropped ----
  // As many as fit the prompt's caps (addImagesToPrompt: 10 images, ~6 MB together, Oct 21
  // 2026; it was a silent `.slice(0, 5)` in each of the three handlers), and a toast for the rest.
  const addComposeFiles = useCallback((files: File[]) => {
    const readers = files.map(
      (f) =>
        new Promise<QueueImageAttachment>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve({ name: f.name, dataUrl: reader.result as string });
          reader.onerror = reject;
          reader.readAsDataURL(f);
        }),
    );
    void Promise.allSettled(readers).then((results) => {
      const imgs = results
        .filter((r): r is PromiseFulfilledResult<QueueImageAttachment> => r.status === 'fulfilled')
        .map((r) => r.value);
      const out = { note: null as string | null };
      setComposeImages((prev) => {
        const fit = addImagesToPrompt(prev, imgs);
        out.note = fit.message;
        return fit.images;
      });
      if (out.note) showToast(out.note, 'warning');
    });
  }, [setComposeImages]);

  // ---- Image file picker ----
  const handleImagePick = useCallback(() => {
    imageInputRef.current?.click();
  }, []);

  const handleImageFiles = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    addComposeFiles(files);
    // Reset input so same file can be re-selected
    e.target.value = '';
  }, [addComposeFiles]);

  const handleRemoveComposeImage = useCallback((idx: number) => {
    setComposeImages((prev) => prev.filter((_, i) => i !== idx));
  }, [setComposeImages]);

  // ---- Paste images/files from clipboard ----
  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length === 0) return;
    // Prevent pasting binary as text
    e.preventDefault();
    addComposeFiles(files);
  }, [addComposeFiles]);

  // ---- Drag and drop files onto compose area ----
  const [dragOver, setDragOver] = useState(false);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    addComposeFiles(files);
  }, [addComposeFiles]);

  // ---- Press-and-hold drag reordering (List AND Card) ----
  // One mechanism for both layouts, on pointer events rather than native HTML5
  // drag: native drag events never fire on touch, so this is what makes
  // reordering work from a phone at all. Item elements register themselves
  // here so the hook can measure real on-screen boxes without querying the DOM
  // by class name.
  const itemElsRef = useRef<Map<number, HTMLElement>>(new Map());
  const registerItemEl = useCallback((id: number, el: HTMLElement | null) => {
    if (el) itemElsRef.current.set(id, el);
    else itemElsRef.current.delete(id);
  }, []);
  const itemIds = useMemo(() => items.map((i) => i.id), [items]);
  const getDragRects = useCallback((): DragRect[] => {
    const out: DragRect[] = [];
    for (const item of items) {
      const el = itemElsRef.current.get(item.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      out.push({ id: item.id, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
    return out;
  }, [items]);
  const handleDragReorder = useCallback((nextIds: number[]) => {
    reorder(sessionId, nextIds);
  }, [reorder, sessionId]);
  // Both layouts carry a held prompt: a List row follows the finger up and down
  // and the rows it passes slide aside; a card (Oct 22 2026) moves both ways and
  // the cards it passes step one cell aside, wrapping across rows.
  const getItemEl = useCallback((id: number) => itemElsRef.current.get(id), []);
  const { draggingId, shifts, cardShifts, onPointerDown: startDrag, scrollGuardRef } =
    useQueueDragReorder(itemIds, getDragRects, handleDragReorder, getItemEl, viewMode);

  // ---- Add to queue ----
  const handleAdd = useCallback(() => {
    const trimmed = composeText.trim();
    if (!trimmed && composeImages.length === 0) return;
    const base = {
      id: localId(),
      sessionId,
      text: trimmed,
      position: items.length,
      createdAt: Date.now(),
      images: composeImages.length > 0 ? [...composeImages] : undefined,
    };
    // Translate the compose form into the runtime options expected by the
    // scheduler. `loop` always gets an interval in ms; `schedule` carries an
    // absolute unix-ms timestamp (computed from the datetime-local input).
    const unitMs =
      composeIntervalUnit === 'sec' ? 1000 : composeIntervalUnit === 'min' ? 60_000 : 3_600_000;
    const intervalMs = Math.max(1, composeIntervalValue) * unitMs;
    let runAt: number | undefined;
    if (composeType === 'schedule' && composeRunAt) {
      const parsed = Date.parse(composeRunAt);
      if (!Number.isNaN(parsed)) runAt = parsed;
    }
    const newItem = applyTypeDefaults(base, IS_LITE_CLIENT ? 'once' : composeType, { intervalMs, runAt });
    add(sessionId, newItem);
    // One patch, one store update. Reset the schedule time so the next
    // 'schedule' item asks for a new one, but keep type + interval — power
    // users often add a batch of the same loop/schedule shape in a row.
    setComposeDraftPatch(sessionId, { text: '', images: [], runAt: '' });
  }, [
    composeText,
    composeImages,
    composeType,
    composeIntervalValue,
    composeIntervalUnit,
    composeRunAt,
    sessionId,
    items.length,
    add,
    setComposeDraftPatch,
  ]);

  // ---- Saved-prompt snippets (compose row) ----
  const saveSnippet = usePromptSnippetStore((s) => s.save);
  const composeSnippetSaved = usePromptSnippetStore((s) => s.hasText(composeText));

  const handleKeepComposeText = useCallback(async () => {
    const result = await saveSnippet(composeText);
    if (result.id == null) {
      showToast(
        composeText.trim() ? 'Could not save that prompt' : 'Nothing to save yet',
        composeText.trim() ? 'error' : 'info',
        2000,
      );
    } else if (result.duplicate) {
      showToast('Already in saved prompts', 'info', 1500);
    } else {
      showToast('Saved for reuse', 'info', 1500);
    }
  }, [saveSnippet, composeText]);

  // ---- Send ----
  // Every kind of prompt goes the same way (lib/sendQueueItem.ts): the Mac sends it and the row says how it went.
  const asked = useQueueAskStore((s) => s.asked);
  const agent = currentSession ? agentName(currentSession) : null;
  const target: SendTarget = { ...currentSession, sessionId, status: sessionStatus };
  /** The agent asks something: whatever is typed now would answer it, so no prompt goes. */
  const askingWords = isAsking(target) ? refusalWords('question', agent ?? 'The agent') : null;
  const statusOf = (item: QueueItem, idx: number): QueueItemStatus | null =>
    queueItemStatus(item, agent) ?? (askingWords && idx === 0 ? { tone: 'warning', text: askingWords } : null);
  const handleSend = (item: QueueItem) => void sendQueueItem(target, item, { enter: submitOnSend, released: startReleased });

  // A prompt that was sent leaves the list; the keyboard's place stays.
  const rowFocus = useRowFocus();

  // ---- Move to another session ----
  /** Single close path, so the anchor never outlives the open picker. */
  const closeMovePicker = useCallback(() => {
    setMovingItemId(null);
    setMoveAnchor(null);
  }, []);

  const handleMoveConfirm = useCallback(
    (targetSessionId: string) => {
      if (movingItemId === null) return;
      const moved = moveToSession([movingItemId], sessionId, targetSessionId).length > 0;
      closeMovePicker();
      showToast(moved ? 'Prompt moved' : 'Not moved: this prompt is being sent', moved ? 'info' : 'warning', moved ? 2000 : 3500);
    },
    [movingItemId, sessionId, moveToSession, closeMovePicker],
  );

  // ---- Drag reorder ----
  // The grip is the drag source (so the row body stays selectable); the whole
  // row is shown as the drag ghost. Live reorder on dragover splices the dragged
  // row to the hovered index and calls `reorder()`, which reindexes `position`
  // (preserving each item's other fields incl. execState) and persists via the
  // store subscription. Dragging an in-flight chain item just moves its list
  // position; its execState is kept, so the scheduler never double-fires.
  // ---- Click/keyboard reorder (More: Move up / Move down) ----
  // A keyboard-reachable alternative to the drag grip. Swaps the item one slot in
  // `dir` and calls the same `reorder()` the drag path uses — which re-stamps only
  // `position`, so an in-flight loop/schedule chain keeps its execState and never re-fires.
  const handleMove = useCallback(
    (item: QueueItem, dir: -1 | 1) => {
      const fromIdx = items.findIndex((i) => i.id === item.id);
      if (fromIdx < 0) return;
      const targetIdx = fromIdx + dir;
      if (targetIdx < 0 || targetIdx >= items.length) return;
      const newItems = [...items];
      const [moved] = newItems.splice(fromIdx, 1);
      newItems.splice(targetIdx, 0, moved);
      reorder(
        sessionId,
        newItems.map((i) => i.id),
      );
    },
    [items, reorder, sessionId],
  );

  // ---- Other sessions for move picker: live ones, by name (lib/queueMoveTargets.ts) ----
  const moveTargets = useMemo(() => queueMoveTargets(sessions.values(), sessionId), [sessions, sessionId]);

  // A queued item's photos: each thumbnail opens full size, like the compose row's. A button,
  // so the row's press-and-hold drag never starts on it (useQueueDragReorder skips buttons).
  const renderItemImages = (item: QueueItem) => {
    if (!item.images || item.images.length === 0) return null;
    return (
      <div className={styles.queueItemImages}>
        {item.images.map((img, i) => (
          <div key={i} className={styles.queueItemThumb}>
            <button
              type="button"
              className={styles.queueImageView}
              onClick={(e) => {
                e.stopPropagation();
                setPreviewImage(img);
              }}
              title={`View ${img.name}`}
              aria-label={`View ${img.name}`}
            >
              <img src={img.dataUrl} alt={img.name} />
            </button>
          </div>
        ))}
      </div>
    );
  };

  /** While selecting, a whole row/card is one checkbox: click, Space or Enter toggles it (or says why it can't merge). */
  const selectProps = (item: QueueItem) => {
    if (!selecting) return {};
    const reason = unmergeableReason(item);
    return {
      role: 'checkbox' as const,
      'aria-checked': selectedIds.has(item.id),
      'aria-disabled': reason !== null || undefined,
      tabIndex: 0,
      title: reason ?? undefined,
      onClick: () => toggleSelected(item),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          toggleSelected(item);
        }
      },
    };
  };
  const selectClass = (item: QueueItem) =>
    !selecting
      ? ''
      : ` ${styles.queueSelectable}${selectedIds.has(item.id) ? ` ${styles.queueSelected}` : ''}${unmergeableReason(item) ? ` ${styles.queueUnselectable}` : ''}`;
  const selectBox = (item: QueueItem) => (
    <span className={`${styles.queueSelectBox}${selectedIds.has(item.id) ? ` ${styles.queueSelectBoxOn}` : ''}`} aria-hidden="true">
      {selectedIds.has(item.id) && <CheckIcon />}
    </span>
  );

  const moreSections = (item: QueueItem, idx: number): MenuSection[] => [{
    id: 'more',
    items: [
      { kind: 'action', id: 'up', label: 'Move up', icon: <MoveRoomUpIcon />, disabled: idx === 0, onSelect: () => handleMove(item, -1) },
      { kind: 'action', id: 'down', label: 'Move down', icon: <MoveRoomDownIcon />, disabled: idx === items.length - 1, onSelect: () => handleMove(item, 1) },
      {
        kind: 'action', id: 'save', label: item.historyId != null ? 'Remove from history' : 'Save to history',
        icon: <StarIcon filled={item.historyId != null} />, onSelect: () => { void handleToggleFavorite(item); },
      },
    ],
  }];

  // One row of buttons for the List, the Cards and a phone. A phone's More is a sheet (a long press is its way to
  // reorder) and its Delete asks first: a stray tap must not cost a prompt.
  const renderItemActions = (item: QueueItem, idx: number) => (
    <>
      <QueueItemActions
        item={asShown(item, asked)}
        number={idx + 1}
        status={statusOf(asShown(item, asked), idx)}
        blocked={askingWords}
        enter={submitOnSend}
        layout={isMobile ? 'touch' : viewMode === 'card' ? 'card' : 'line'}
        onSend={() => handleSend(item)}
        onEdit={() => setOpenEdit({ sessionId, item })}
        onMoveTo={(trigger) => {
          if (movingItemId === item.id) {
            closeMovePicker();
            return;
          }
          setMoveAnchor(trigger);
          setMovingItemId(item.id);
        }}
        moving={movingItemId === item.id}
        onDelete={() => (isMobile ? setDeleteItemId(item.id) : remove(sessionId, item.id))}
        {...(isMobile ? { onMore: () => setMoreItemId(item.id) } : { more: moreSections(item, idx) })}
      />

      {/* Move-to picker (the phone's is one sheet for the whole list, below) */}
      {!isMobile && movingItemId === item.id && (
        <QueueMovePicker
          anchor={moveAnchor}
          targets={moveTargets}
          onSelect={handleMoveConfirm}
          onClose={closeMovePicker}
        />
      )}
    </>
  );

  // ---- Phone sheets: More and the delete confirmation ----
  const moreIdx = moreItemId === null ? -1 : items.findIndex((i) => i.id === moreItemId);
  const moreItem = moreIdx >= 0 ? items[moreIdx] : null;
  const deleteIdx = deleteItemId === null ? -1 : items.findIndex((i) => i.id === deleteItemId);
  const deleteItem = deleteIdx >= 0 ? items[deleteIdx] : null;
  const closeMore = useCallback(() => setMoreItemId(null), []);
  const cancelDelete = useCallback(() => setDeleteItemId(null), []);
  const moveToTop = (item: QueueItem) => {
    const rest = items.filter((i) => i.id !== item.id).map((i) => i.id);
    reorder(sessionId, [item.id, ...rest]);
  };

  // The header's label: shared by the docked toggle (a button) and the float window's
  // static copy of it.
  const queueLabel = (
    <>
      QUEUE{' '}
      {/* Active = enabled rows the scheduler may send; inactive = rows
          switched off with their own toggle ("— paused —" on the row).
          Not called "paused" here: in this header that word is the
          held-queue chip's. Session-wide states (held, automation
          paused, auto-send off) have their own notices and are not
          folded into these numbers. */}
      <span className={styles.queueCount}>
        {items.length === 0 ? (
          '(0)'
        ) : (
          <>
            ({activeCount} active{' '}
            <span className={styles.queueCountInactive}>· {items.length - activeCount} inactive</span>)
          </>
        )}
      </span>
      {/* Collapsed, the held-queue notice is out of sight — say it here
          so a paused queue never looks like a broken one. Clicking
          expands to the notice (and its Resume). Expanded, the notice
          says it, so no chip. */}
      {collapsed && queueHold && items.length > 0 && (
        <span className={styles.queueHoldChip}>
          {queueHold === 'not-started'
            ? '⏳ not started'
            : queueHold === 'cancelled' ? '⏸ paused' : queueHold === 'background' ? '⏳ shell' : '⏳ subagents'}
        </span>
      )}
    </>
  );

  if (IS_LITE_CLIENT) {
    const openForm = editing && queueIdNow(editing.sessionId) === sessionId ? editing : null;
    // Its prompt was sent meanwhile: the form keeps its row, on top, where the queue sends from.
    const formLeft = openForm !== null && !items.some((it) => it.id === openForm.item.id);
    return <section className={lite.queue} aria-label="Prompt queue" {...rowFocus}>
      <div className={lite.queueHead}>
        <Button aria-expanded={!collapsed} onClick={() => setDockedCollapsed(!collapsed)}>
          {collapsed ? '▸' : '▾'} Queue · {items.length}
        </Button>
        <Button pressed={autoSend} onClick={() => setAutoSend(sessionId, !autoSend)}>
          Auto-send {autoSend ? 'on' : 'off'}
        </Button>
      </div>
      {!collapsed && <>
        <div className={lite.compose}>
          <TextArea rows={1} aria-label="Prompt" placeholder="Queue a prompt" value={composeText}
            onChange={e => setComposeText(e.target.value)}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) handleAdd();
            }} />
          <Button variant="primary" disabled={!composeText.trim()} onClick={handleAdd}>Add</Button>
        </div>
        {queueHold && items.length > 0 && <QueueHoldBanner hold={queueHold} sessionId={sessionId}
          card={currentSession} runningSubagents={runningSubagents} runningBackground={runningBackground} />}
        {(formLeft ? [openForm.item, ...items] : items).map((item, row) => {
          const index = formLeft ? row - 1 : row;
          const shown = asShown(item, asked);
          const type = itemType(item);
          return <article className={lite.prompt} key={item.id} data-queue-item={item.id}>
            {openForm?.item.id === item.id ? <>
              <div role="status">{formLeft && <p className={lite.notice}>{LEFT_QUEUE_WORDS}</p>}</div>
              <TextArea aria-label="Edit prompt" value={openForm.text} onChange={e => setEditing({ ...openForm, text: e.target.value })} />
              <Button disabled={!openForm.text.trim()} onClick={() => {
                if (saveQueueEdit(sessionId, openForm.item, { text: openForm.text.trim() })) setEditing(null);
              }}>Save</Button>
              <IconButton label="Cancel" onClick={() => setEditing(null)}>×</IconButton>
            </> : <>
              <div className={lite.text}>
                {type !== 'once' && <span className={lite.type}>{type}</span>}
                {item.text}{item.images?.length ? ' · ' + item.images.length + ' attachments' : ''}
              </div>
              <QueueItemActions item={shown} number={index + 1} status={statusOf(shown, index)} blocked={askingWords}
                enter={submitOnSend} layout="card" more={moreSections(item, index)}
                onSend={() => handleSend(item)} onEdit={() => setEditing({ sessionId, item, text: item.text })}
                onDelete={() => remove(sessionId, item.id)}>
                <IconButton label={item.disabled ? 'Resume prompt' : 'Pause prompt'} disabled={isSending(shown)} pressed={!!item.disabled}
                  onClick={() => handleToggleEnabled(item)}>{item.disabled ? <ResumeIcon /> : <PauseIcon />}</IconButton>
              </QueueItemActions>
            </>}
          </article>;
        })}
      </>}
    </section>;
  }

  return (
    <div
      className={`${styles.queuePanel}${collapsed ? ` ${styles.collapsed}` : ''}${fullHeight ? ` ${styles.queuePanelFull}` : ''}${isMobile ? ` ${styles.queuePanelPhone}` : ''}`}
      data-queue-panel=""
    >
      {/* Toggle header */}
      <div className={styles.queueHeader}>
        {fixedOpen ? (
          // The float window is the whole window, and on a phone the QUEUE tab is the
          // queue's only home: there is nothing to collapse, so the header is a label —
          // not a disabled button, which assistive tech would announce as "dimmed" for
          // something with nothing to act on.
          <div className={`${styles.queueToggle} ${styles.queueToggleStatic}`}>{queueLabel}</div>
        ) : (
          <button
            className={styles.queueToggle}
            onClick={() => setDockedCollapsed(!collapsed)}
            aria-expanded={!collapsed}
          >
            <span className={styles.queueToggleArrow}>&#x25B6;</span>
            {queueLabel}
          </button>
        )}
        <button
          className={`${styles.queueHistoryBtn}${isMobile ? ` ${styles.queuePhoneControl}` : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            setHistoryOpen(true);
          }}
          title={
            historyCount > 0
              ? `Queue history (${historyCount} saved)`
              : 'Queue history — save items to reuse them across sessions'
          }
          aria-label={isMobile ? `Queue history${historyCount > 0 ? `, ${historyCount} saved` : ''}` : undefined}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
          </svg>
          {isMobile && <span className={styles.queuePhoneControlLabel}>History</span>}
          {historyCount > 0 && <span className={styles.queueHistoryBadge}>{historyCount}</span>}
        </button>
        {/* Select → Merge (queueMergeDraft.ts): on while choosing prompts to merge into one. */}
        {items.length >= 2 && !collapsed && (
          <button
            type="button"
            className={`${styles.queueHistoryBtn}${selecting ? ` ${styles.queueSelectOn}` : ''}${isMobile ? ` ${styles.queuePhoneControl}` : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              if (selecting) exitSelecting();
              else setSelecting(true);
            }}
            aria-pressed={selecting}
            aria-label="Select prompts to merge"
            title={selecting ? 'Stop selecting' : 'Select prompts to merge into one'}
          >
            <SelectItemsIcon />
            {isMobile && <span className={styles.queuePhoneControlLabel}>Select</span>}
          </button>
        )}
        {/* Icon shows the DESTINATION view (grid glyph while in List mode,
            list glyph while in Card mode) — same "click to switch to X"
            convention as the rest of the header's icon buttons. Not on a
            phone, which has one layout; there the two switches take a line of
            their own under the count and History. */}
        {isMobile && <span className={styles.queuePhoneBreak} aria-hidden="true" />}
        {/* The shared List view / Card view control (Dec 10 2026; was one toggle showing the destination).
            The header collapses the queue on a click, so the switch keeps its clicks to itself. */}
        {!isMobile && (
          <span className={styles.queueViewSwitch} onClick={(e) => e.stopPropagation()}>
            <ViewModeSwitch size="sm" value={queueViewMode} onChange={setQueueViewMode} />
          </span>
        )}
        {/* Not on a phone: Auto-Enter is always on in the app (submitOnSend). */}
        {!isMobile && <button
          className={`${styles.autoEnterToggle} ${autoEnter ? styles.autoEnterOn : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            const next = !autoEnter;
            // Independent of Auto-send (Aug 2026 — see setAutoEnter's comment
            // in queueStore.ts). This toggle only decides HOW a prompt is
            // delivered once something fires it; it never touches Auto-send,
            // which decides WHEN. When Auto-send happens to be off, the toast
            // says so explicitly rather than silently flipping it on — the
            // `queueAutoSendBanner` below stays the one place that explains
            // Auto-send's own effect.
            setAutoEnter(sessionId, next);
            showToast(
              next
                ? autoSend
                  ? 'Auto-Enter ON — prompts send & submit automatically'
                  : 'Auto-Enter ON — prompts will be typed & submitted when sent, '
                    + 'but Auto-send is OFF so nothing goes on its own (use Send)'
                : 'Auto-Enter disabled — prompt typed only, press Enter yourself',
              'info',
              2200,
            );
          }}
          title={
            autoEnter
              ? 'Auto-Enter ON — prompt is typed AND submitted (real Enter keystroke)'
              : 'Auto-Enter OFF — prompt is typed only; press Enter yourself to submit'
          }
        >
          <AutoEnterIcon />
        </button>}
        <button
          className={`${styles.autoSendToggle} ${autoSend ? styles.autoSendOn : ''}${isMobile ? ` ${styles.queuePhoneControl}` : ''}`}
          aria-pressed={isMobile ? autoSend : undefined}
          onClick={(e) => {
            e.stopPropagation();
            const next = !autoSend;
            setAutoSend(sessionId, next);
            showToast(next ? 'Auto-send enabled' : 'Auto-send disabled', 'info', 1500);
          }}
          title={
            autoSend
              ? 'Auto-send ON — prompts sent automatically when session is waiting'
              : 'Auto-send OFF — prompts stay in queue'
          }
        >
          <AutoSendIcon />
          {isMobile && (
            <span className={styles.queuePhoneControlLabel}>
              Auto-send <span className={styles.queuePhoneControlState}>{autoSend ? 'on' : 'off'}</span>
            </span>
          )}
        </button>
        {/* Detach and collapse are ACTIONS on the panel, not more toggles: a
            hairline sets them apart. Neither is offered inside the float window
            (it already is the float, and it is the whole window). Detach's glyph
            is the shared window-with-arrow family (the PROJECT tab's float
            button); it is not offered on a phone either (a second window is not
            a phone workflow — see lib/platform.ts, rule 3), and nor is collapse
            (the phone's QUEUE tab is never folded — see `fixedOpen`). */}
        {!fixedOpen && <span className={styles.queueHeaderDivider} aria-hidden="true" />}
        {canFloat && (
          <Tooltip {...tooltips.floatQueue}>
            <button
              type="button"
              className={styles.queueHistoryBtn}
              onClick={(e) => {
                e.stopPropagation();
                void handleFloat();
              }}
              aria-label={tooltips.floatQueue.label}
            >
              <DetachIcon />
            </button>
          </Tooltip>
        )}
        {/* Collapse, last in the row like the app's other minimize controls. It
            stays while collapsed (as Expand), so nothing beside it moves. The
            glyph is a chevron pointing where the panel goes — down folds it to
            its header, up brings it back — not the ▶ triangle, which is the
            label's own state marker, and not UnfoldIcon, which already means
            "show this whole prompt" in the rows below. */}
        {!fixedOpen && (
          <Tooltip {...collapseTip}>
            <button
              type="button"
              className={styles.queueHistoryBtn}
              onClick={(e) => {
                e.stopPropagation();
                setDockedCollapsed(!collapsed);
              }}
              // The label names the action and changes with it; the state itself
              // is the ▶ label's aria-expanded, so it is not encoded twice here.
              aria-label={collapseTip.label}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {collapsed ? <polyline points="6 15 12 9 18 15" /> : <polyline points="6 9 12 15 18 9" />}
              </svg>
            </button>
          </Tooltip>
        )}
      </div>

      {/* Body */}
      <div className={styles.queueBody} data-queue-body="" {...rowFocus}>
        {selecting && (
          <div className={styles.queueSelectBar} role="toolbar" aria-label="Merge selected prompts">
            <span className={styles.queueSelectCount}>
              {selectedItems.length === 0 ? 'Choose the prompts to merge' : `${selectedItems.length} selected`}
            </span>
            <button
              type="button"
              className={styles.queueSelectMerge}
              onClick={startMerge}
              disabled={selectedItems.length < 2}
              title={selectedItems.length < 2 ? 'Select at least two prompts' : `Merge ${selectedItems.length} prompts into one`}
            >
              <MergeIcon />
              <span>Merge{selectedItems.length >= 2 ? ` ${selectedItems.length}` : ''}</span>
            </button>
            <button type="button" className={styles.queueSelectCancel} onClick={exitSelecting}>
              Cancel
            </button>
          </div>
        )}
        {/* Auto-send-off warning: shown whenever Auto-send is OFF so the user
            always sees WHY the Loop/Schedule pills are disabled — even before
            they've added any timed items. The wording shifts based on whether
            the queue already has existing timed items that won't fire. */}
        {!autoSend && (
          <div className={styles.queueAutoSendBanner}>
            <span>
              {items.some((it) => itemType(it) !== 'once')
                ? '⚠ Auto-send is OFF — Loop and Schedule items will not fire.'
                : '⚠ Auto-send is OFF — Loop and Schedule are disabled. Enable to unlock them.'}
            </span>
            <button
              className={styles.queueAutoSendBannerBtn}
              onClick={() => {
                setAutoSend(sessionId, true);
                showToast('Auto-send enabled', 'info', 1500);
              }}
            >
              Enable
            </button>
          </div>
        )}
        {/* Held: the user stopped the last turn (Esc ends it as `waiting`, so
            without this the queue would send its next prompt into the turn
            they just stopped), or subagents are still running, or its CLI has
            not reported that it started. Only when there is something waiting
            to send. */}
        {queueHold && items.length > 0 && (
          <QueueHoldBanner
            hold={queueHold}
            sessionId={sessionId}
            card={currentSession}
            runningSubagents={runningSubagents}
            runningBackground={runningBackground}
          />
        )}
        {/* Why the queue isn't sending right now (Nov 28 2026): mid-turn, every prompt switched off,
            the Mac wouldn't send the next one, or a phone app with no Mac window to send. */}
        <QueueWaitNote
          sessionId={sessionId}
          items={items}
          autoSend={autoSend}
          automationPaused={automationConfig.paused}
          held={!!queueHold}
          sessionStatus={sessionStatus}
          agent={agent}
          phone={isMobile}
        />
        {/* Compose */}
        <div
          className={`${styles.queueCompose}${dragOver ? ` ${styles.queueComposeDragOver}` : ''}`}
          data-queue-compose={fixedOpen ? undefined : sessionId}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          <AutocompleteTextarea
            className={styles.queueTextarea}
            placeholder={
              terminalDraft
                ? `${terminalDraft}  ⇥ Tab to take it from the terminal`
                : suggestion
                ? `${suggestion}  ⇥ Tab to use`
                : isMobile
                  ? 'Add a prompt to the queue… (/ commands, @ files)'
                  : 'Add a prompt to the queue... (/ for commands, @ for files, Cmd+V for images)'
            }
            rows={2}
            value={composeText}
            onChange={setComposeText}
            sessionId={sessionId}
            projectPath={currentProjectPath}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                handleAdd();
              } else if (e.key === 'Tab' && !e.shiftKey && terminalDraft && composeText === '') {
                e.preventDefault();
                void handleTakeInput();
              } else if (e.key === 'Tab' && !e.shiftKey && suggestion) {
                e.preventDefault();
                setComposeText(suggestion);
              }
            }}
            // On a phone `/` and `$` belong to the suggestion bar under the box (AASC-20).
            commandMenu={!isMobile}
            textareaRef={setComposeTextarea}
          />
          {isMobile && (
            <Suspense fallback={null}>
              <PhoneSuggestionBar
                className={phoneStyles.composeSuggestions}
                text={composeText}
                onChange={setComposeText}
                textarea={composeTextarea}
                sessionId={sessionId}
                projectPath={currentProjectPath}
              />
            </Suspense>
          )}
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*,.pdf,.txt,.md,.json,.csv,.xml,.yaml,.yml,.log"
            multiple
            style={{ display: 'none' }}
            onChange={handleImageFiles}
          />
          {/* Grouped so all four buttons wrap to a second line together instead
              of squeezing the textarea to an unusable sliver in a narrow panel. */}
          <div className={styles.queueComposeActions}>
            {canTakeInput && (
              <button
                className={`${styles.toolbarBtn} ${styles.queueSnippetBtn} ${styles.queueTakeBtn}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  void handleTakeInput();
                }}
                disabled={takingInput}
                aria-busy={takingInput}
                title="Take the text from Claude's input box (hold Space in the terminal to dictate)"
                aria-label="Take the text from Claude's input box"
              >
                <TakeInputIcon />
              </button>
            )}
            {/* Keep / insert a saved prompt. Two distinct marks on purpose: the
              single bookmark captures THIS text, the bookmark stack opens the
              library. Both are separate from a row's Save to history, which saves a
              whole queue item (type + interval + chains) rather than text. */}
            <button
              className={`${styles.toolbarBtn} ${styles.queueSnippetBtn}${composeSnippetSaved ? ` ${styles.queueSnippetBtnOn}` : ''}`}
              onClick={() => {
                void handleKeepComposeText();
              }}
              disabled={!composeText.trim()}
              title={
                composeSnippetSaved
                  ? 'Already in saved prompts'
                  : 'Keep this prompt for reuse in any prompt box'
              }
              aria-label="Keep prompt for reuse"
            >
              <BookmarkIcon filled={composeSnippetSaved} />
            </button>
            <button
              className={`${styles.toolbarBtn} ${styles.queueSnippetBtn}`}
              {...{ [SNIPPET_TRIGGER_ATTR]: 'compose' }}
              onClick={(e) => {
                // Read it now: React clears currentTarget after the click, and the updater can run later than that.
                const trigger = e.currentTarget;
                setSnippetAnchor((prev) => (prev ? null : trigger));
              }}
              aria-haspopup="dialog"
              aria-expanded={snippetAnchor !== null}
              title="Insert a saved prompt"
              aria-label="Insert a saved prompt"
            >
              <BookmarkStackIcon />
            </button>
            {isMobile ? (
              <Suspense fallback={null}>
                <QueuePhotoButtons
                  sessionId={sessionId}
                  count={composeImages.length}
                  buttonClassName={`${styles.toolbarBtn} ${styles.queueAttachBtn}`}
                />
                {/* Keyed per session: a switch unmounts it, which cancels a recording, so the words never land in another draft. */}
                <QueueDictation
                  key={sessionId}
                  sessionId={sessionId}
                  textarea={composeTextarea}
                  buttonClassName={`${styles.toolbarBtn} ${styles.queueAttachBtn}`}
                />
              </Suspense>
            ) : (
            <button
              className={`${styles.toolbarBtn} ${styles.queueAttachBtn}`}
              onClick={handleImagePick}
              title="Attach images"
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>
            )}
            <button
              className={`${styles.toolbarBtn} ${styles.queueAddBtn}`}
              onClick={handleAdd}
              disabled={!composeText.trim() && composeImages.length === 0}
            >
              ADD
            </button>
          </div>
          {snippetAnchor && (
            <PromptSnippetPicker
              anchor={snippetAnchor}
              onInsert={(text) => setComposeText((prev) => appendSnippet(prev, text))}
              onClose={() => setSnippetAnchor(null)}
            />
          )}
        </div>

        {/* Automation type selector — Once / Loop (interval) / Schedule (datetime).
            Loop/Schedule are gated on Auto-send because the scheduler short-
            circuits when Auto-send is OFF, so picking those types would just
            create dead items. */}
        <div className={styles.queueAutomationRow}>
          <div className={styles.queueTypePills}>
            {(['once', 'loop', 'schedule'] as QueueItemType[]).map((t) => {
              const requiresAutoSend = t !== 'once';
              const disabled = requiresAutoSend && !autoSend;
              return (
                <button
                  key={t}
                  className={`${styles.queueTypePill}${composeType === t ? ` ${styles.queueTypePillActive}` : ''}${disabled ? ` ${styles.queueTypePillDisabled}` : ''}`}
                  onClick={() => {
                    if (!disabled) setComposeType(t);
                  }}
                  disabled={disabled}
                  title={
                    disabled
                      ? 'Auto-send is OFF — enable it (✈ icon in the queue header) to use Loop/Schedule'
                      : t === 'once'
                        ? 'Fire once when session goes idle (default)'
                        : t === 'loop'
                          ? 'Repeat every N seconds/minutes/hours'
                          : 'Fire once at a specific date/time'
                  }
                >
                  <QueueTypeLabel type={t} />
                </button>
              );
            })}
          </div>
          {composeType === 'loop' && (
            <span className={styles.queueIntervalGroup}>
              every
              <input
                type="number"
                min={1}
                className={styles.queueIntervalInput}
                value={composeIntervalValue}
                onChange={(e) => setComposeIntervalValue(Math.max(1, Number(e.target.value) || 1))}
              />
              <select
                className={styles.queueIntervalUnit}
                value={composeIntervalUnit}
                onChange={(e) => setComposeIntervalUnit(e.target.value as 'sec' | 'min' | 'hour')}
              >
                <option value="sec">sec</option>
                <option value="min">min</option>
                <option value="hour">hour</option>
              </select>
            </span>
          )}
          {composeType === 'schedule' && (
            <span className={styles.queueScheduleGroup}>
              at
              <input
                type="datetime-local"
                className={styles.queueScheduleInput}
                value={composeRunAt}
                onChange={(e) => setComposeRunAt(e.target.value)}
              />
            </span>
          )}
        </div>

        {composeImages.length > 0 && (
          <div className={styles.queueComposeImages}>
            {composeImages.map((img, i) => (
              <div key={i} className={styles.queueImageThumb}>
                <button
                  type="button"
                  className={styles.queueImageView}
                  onClick={() => setPreviewImage(img)}
                  title={`View ${img.name}`}
                  aria-label={`View ${img.name}`}
                >
                  <img src={img.dataUrl} alt={img.name} />
                </button>
                <button
                  className={styles.queueImageRemove}
                  onClick={() => handleRemoveComposeImage(i)}
                  title="Remove image"
                  aria-label={isMobile ? `Remove image ${i + 1} (${img.name})` : undefined}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}

        {previewImage && (
          <ImagePreview src={previewImage.dataUrl} name={previewImage.name} onClose={closePreview} />
        )}

        {/* Queue list — List (rows) or Card (wrapping grid); both drag to
            reorder, with the same grip (QueueDragGrip). Both share every
            per-item handler, QueueItemMeta and renderItemActions, so they can
            never disagree about what a given item's state means. */}
        {isMobile && items.length > 1 && (
          <p className={phoneStyles.hint}>Press and hold a prompt to drag it to a new place.</p>
        )}
        {viewMode === 'list' ? (
          <div className={`${styles.queueList}${draggingId !== null ? ` ${styles.queueListCarry}` : ''}`} ref={scrollGuardRef}>
            {items.length === 0
              ? null
              : items.map((item, idx) => (
                  <div
                    key={item.id}
                    ref={(el) => registerItemEl(item.id, el)}
                    className={`${styles.queueItem}${draggingId === item.id ? ` ${styles.dragging}` : ''}${item.disabled ? ` ${styles.queueItemDisabled}` : ''}${expandedIds.has(item.id) ? ` ${styles.queueItemExpanded}` : ''}${selectClass(item)}`}
                    style={shifts.has(item.id) ? ({ '--queue-shift': `${shifts.get(item.id)}px` } as CSSProperties) : undefined}
                    onPointerDown={selecting ? undefined : (e) => startDrag(e, item.id)}
                    data-queue-item={item.id}
                    {...selectProps(item)}
                  >
                    {selecting ? (
                      selectBox(item)
                    ) : (
                      <>
                        <QueueDragGrip />
                        <button
                          className={`${styles.queueToggleBtn}${item.disabled ? ` ${styles.queueToggleBtnOff}` : ` ${styles.queueToggleBtnOn}`}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleEnabled(item);
                          }}
                          title={
                            item.disabled ? 'Paused — click to enable' : 'Enabled — click to pause'
                          }
                          aria-label={item.disabled ? 'Enable item' : 'Pause item'}
                        >
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
                            <line x1="12" y1="2" x2="12" y2="12" />
                          </svg>
                        </button>
                      </>
                    )}
                    <span className={styles.queuePos}>{idx + 1}</span>

                    <div className={styles.queueTextCol}>
                      {item.text && (
                        <QueueItemText
                          text={item.text}
                          sessionId={item.sessionId}
                          expanded={expandedIds.has(item.id)}
                          onToggle={() => toggleExpanded(item.id)}
                        />
                      )}
                      {renderItemImages(item)}
                    </div>

                    <QueueItemMeta item={item} windows={automationConfig.loopExcludeWindows} />

                    {!selecting && renderItemActions(item, idx)}
                  </div>
                ))}
          </div>
        ) : (
          <div className={`${styles.queueCardGrid}${draggingId !== null ? ` ${styles.queueCardGridCarry}` : ''}`} ref={scrollGuardRef}>
            {items.length === 0
              ? null
              : items.map((item, idx) => {
                const shift = cardShifts.get(item.id);
                return (
                  <div
                    key={item.id}
                    ref={(el) => registerItemEl(item.id, el)}
                    className={`${styles.queueCard}${draggingId === item.id ? ` ${styles.dragging}` : ''}${item.disabled ? ` ${styles.queueItemDisabled}` : ''}${selectClass(item)}`}
                    style={shift ? ({ '--queue-shift-x': `${shift.x}px`, '--queue-shift-y': `${shift.y}px` } as CSSProperties) : undefined}
                    onPointerDown={selecting ? undefined : (e) => startDrag(e, item.id)}
                    data-queue-item={item.id}
                    {...selectProps(item)}
                  >
                    {/* Drag to reorder (useQueueDragReorder): cards had no drag at
                      first (a wrapping grid was said to have no clear drop
                      target), then a fade and a caret line; since Oct 22 2026 the
                      held card is carried both ways and the cards it passes step
                      aside, as List rows do. More has Move up and Move down, for the keyboard. */}
                    <div className={styles.queueCardHeader}>
                      {selecting ? (
                        selectBox(item)
                      ) : (
                        <>
                          <QueueDragGrip />
                          <button
                            className={`${styles.queueToggleBtn}${item.disabled ? ` ${styles.queueToggleBtnOff}` : ` ${styles.queueToggleBtnOn}`}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleEnabled(item);
                            }}
                            title={
                              item.disabled ? 'Paused — click to enable' : 'Enabled — click to pause'
                            }
                            aria-label={item.disabled ? 'Enable item' : 'Pause item'}
                          >
                            <svg
                              width="12"
                              height="12"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
                              <line x1="12" y1="2" x2="12" y2="12" />
                            </svg>
                          </button>
                        </>
                      )}
                      <span className={styles.queuePos}>{idx + 1}</span>
                    </div>

                    <div className={styles.queueTextCol}>
                      {item.text && (
                        <QueueItemText
                          text={item.text}
                          sessionId={item.sessionId}
                          expanded={expandedIds.has(item.id)}
                          onToggle={() => toggleExpanded(item.id)}
                        />
                      )}
                      {renderItemImages(item)}
                    </div>

                    <QueueItemMeta item={item} windows={automationConfig.loopExcludeWindows} />

                    {!selecting && renderItemActions(item, idx)}
                  </div>
                );
              })}
          </div>
        )}

        {/* Only with a loop or a schedule in the queue, so plain one-offs stay uncluttered. */}
        {items.some((it) => itemType(it) !== 'once') && (
          <QueueStatusRow
            sessionId={sessionId}
            status={sessionStatus}
            items={items}
            config={automationConfig}
            onQuietHours={() => setQuietHoursOpen(true)}
          />
        )}
      </div>
      {quietHoursOpen && (
        <LoopExcludeWindowsModal
          windows={automationConfig.loopExcludeWindows ?? []}
          onClose={() => setQuietHoursOpen(false)}
          onSave={(windows) => setLoopExcludeWindows(sessionId, windows)}
        />
      )}
      {openEdit && <QueueItemEditor {...openEdit} onClose={() => setOpenEdit(null)} />}
      {mergeDraft && (
        <QueueItemEditModal
          item={mergeDraft.item}
          title={`Merge ${mergeDraft.ids.length} prompts`}
          autoSendEnabled={autoSend}
          sessionId={sessionId}
          projectPath={currentProjectPath}
          onClose={() => setMergeDraft(null)}
          onSave={(patch) => {
            const merged = mergeItems(
              queueIdNow(mergeDraft.sessionId),
              mergeDraft.ids,
              { ...patch, text: patch.text ?? mergeDraft.item.text },
              mergeDraft.sources,
            );
            if (!merged) {
              // The form stays, with what was written in it.
              showToast('Not merged: one of those prompts was sent, edited or removed meanwhile', 'warning', 3500);
              return false;
            }
            setMergeDraft(null);
            exitSelecting();
            showToast(`Merged ${mergeDraft.ids.length} prompts into one`, 'success', 1800);
            return true;
          }}
        />
      )}
      <QueueHistorySheet
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        currentSessionId={sessionId}
        currentSessionTitle={currentSessionTitle}
      />
      {isMobile && (
        <>
          <Suspense fallback={null}>
            <QueueMoveSheet
              open={movingItemId !== null}
              targets={moveTargets}
              onSelect={handleMoveConfirm}
              onClose={closeMovePicker}
            />
          </Suspense>
          <BottomSheet open={moreItem !== null} onClose={closeMore} title={`Prompt ${moreIdx + 1}`}>
            {moreItem && (
              <>
                <p className={phoneStyles.sheetPreview}>{promptPreview(moreItem)}</p>
                <div className={phoneStyles.sheetActions}>
                  <Button onClick={() => moveToTop(moreItem)} disabled={moreIdx === 0}>⤒ Move to top</Button>
                  <Button onClick={() => handleMove(moreItem, -1)} disabled={moreIdx === 0}>▲ Move up</Button>
                  <Button onClick={() => handleMove(moreItem, 1)} disabled={moreIdx === items.length - 1}>
                    ▼ Move down
                  </Button>
                  <Button onClick={() => { void handleToggleFavorite(moreItem); }}>
                    {moreItem.historyId != null ? 'Remove from history' : 'Save to history'}
                  </Button>
                </div>
              </>
            )}
          </BottomSheet>
          <ConfirmSheet
            open={deleteItem !== null}
            title={`Delete prompt ${deleteIdx + 1}?`}
            message={
              deleteItem && (
                <>
                  <span className={phoneStyles.sheetPreview}>{promptPreview(deleteItem)}</span>
                  It leaves this session&apos;s queue on every device.
                </>
              )
            }
            confirmLabel="Delete"
            danger
            onCancel={cancelDelete}
            onConfirm={() => {
              if (deleteItem) remove(sessionId, deleteItem.id);
              setDeleteItemId(null);
            }}
          />
        </>
      )}
    </div>
  );
}
