/**
 * QueueItemEditModal — three-pane editor for a Loop or Schedule queue item:
 *   ┌───────────────────────────────────────────────────────────┐
 *   │ Type / interval / runAt selector                          │
 *   │                                                            │
 *   │ BEFORE chain (steps that run before the main prompt)      │
 *   │   ▸ /context           [↑][↓][✕]                          │
 *   │   ▸ check git status   [↑][↓][✕]                          │
 *   │   [+ Add before-step]                                      │
 *   │                                                            │
 *   │ MAIN prompt (required)                                     │
 *   │   ┌─────────────────────────────────────────────────┐     │
 *   │   │ analyze recent commits and summarize             │     │
 *   │   └─────────────────────────────────────────────────┘     │
 *   │                                                            │
 *   │ AFTER chain (steps that run after the main prompt)        │
 *   │   ▸ /compact           [↑][↓][✕]                          │
 *   │   [+ Add after-step]                                       │
 *   │                                                            │
 *   │   [Delete item]            [Cancel]    [Save]              │
 *   └───────────────────────────────────────────────────────────┘
 *
 * Renders as a self-contained overlay (not using the global Modal store) so
 * QueueTab can carry per-item state in its own component scope.
 */
import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import type {
  QueueItem,
  ChainStep,
  ExcludeWindow,
  QueueItemType,
  QueueImageAttachment,
} from '@/stores/queueStore';
import TimePicker12 from '@/components/ui/TimePicker12';
import AutocompleteTextarea from '@/components/ui/AutocompleteTextarea';
import PromptSnippetPicker, {
  BookmarkIcon,
  BookmarkStackIcon,
  SNIPPET_TRIGGER_ATTR,
} from './PromptSnippetPicker';
import QueueTypeLabel from './QueueTypeLabel';
import EffortStepPicker, { EffortIcon } from './EffortStepPicker';
import ModelStepPicker, { ModelIcon } from './ModelStepPicker';
import { appendSnippet } from '@/lib/promptSnippetInsert';
import { EFFORT_TRIGGER_ATTR, effortStepText, type EffortLevel } from '@/lib/queueEffort';
import { MODEL_TRIGGER_ATTR, modelStepText, type ModelOption } from '@/lib/queueModel';
import { detectCli } from '@/lib/cliDetect';
import { usePromptSnippetStore } from '@/stores/promptSnippetStore';
import { useSessionStore } from '@/stores/sessionStore';
import { showToast } from '@/components/ui/ToastContainer';
import { addImagesToPrompt } from '@/lib/queueImageLimits';
import { ConfirmSheet } from '@/components/ui/BottomSheet';
import ImagePreview from '@/components/ui/ImagePreview';
import { useIsMobile } from '@/lib/platform';
import { withVideoPaths } from '@/lib/videoPaths';
import styles from '@/styles/modules/Terminal.module.css';
import dress from '@/styles/modules/PhoneDress.module.css';

interface QueueItemEditModalProps {
  item: QueueItem;
  onClose: () => void;
  /** False keeps the form open: nothing was saved (queueEdit.ts). */
  onSave: (patch: Partial<QueueItem>) => boolean | void;
  /** Absent for a draft that isn't an item yet (QUEUE's Merge): no Delete button then. */
  onDelete?: () => void;
  /** Whether Auto-send is currently enabled on the parent session. When OFF,
   *  Loop and Schedule types are disabled because they wouldn't fire. */
  autoSendEnabled: boolean;
  /** Header text. Defaults to "Edit queue item". The history sheet passes
   *  "Edit history entry" so the title reflects what's being modified. */
  title?: string;
  /** Said above the form: its prompt has left the queue, say (QueueItemEditor). */
  notice?: string;
  /** Session id — passed through to the autocomplete in every prompt textarea
   *  so `/` lookups use the right CLI's command/skill index. */
  sessionId: string;
  /** Project path — passed through to autocomplete so `@` file lookups have
   *  a directory to search. Optional; when missing, file autocomplete is
   *  silently disabled. */
  projectPath?: string | null;
}

let nextStepId = Date.now();
function newStepId(): number {
  return nextStepId++;
}

/** The phone's photo library and camera (the queue compose box's own pair), loaded on a phone only. */
const PhotoPickButtons = lazy(() => import('@/components/mobile/QueuePhotoButtons').then((m) => ({ default: m.PhotoPickButtons })));

/** Read up to 5 dropped/pasted/picked files into base64 image attachments. */
function filesToImages(files: File[]): Promise<QueueImageAttachment[]> {
  const readers = files.slice(0, 5).map(
    (f) =>
      new Promise<QueueImageAttachment>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ name: f.name, dataUrl: reader.result as string });
        reader.onerror = reject;
        reader.readAsDataURL(f);
      }),
  );
  return Promise.allSettled(readers).then((results) =>
    results
      .filter((r): r is PromiseFulfilledResult<QueueImageAttachment> => r.status === 'fulfilled')
      .map((r) => r.value),
  );
}

/** Convert an item's intervalMs into the (value, unit) tuple used by the form. */
function splitInterval(ms: number | undefined): { value: number; unit: 'sec' | 'min' | 'hour' } {
  if (!ms || ms <= 0) return { value: 10, unit: 'min' };
  if (ms % 3_600_000 === 0) return { value: ms / 3_600_000, unit: 'hour' };
  if (ms % 60_000 === 0) return { value: ms / 60_000, unit: 'min' };
  return { value: Math.max(1, Math.round(ms / 1000)), unit: 'sec' };
}

/** Convert a unix-ms timestamp into the <input type="datetime-local"> string format. */
function toDatetimeLocal(ms: number | undefined): string {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function QueueItemEditModal({
  item,
  onClose,
  onSave,
  onDelete,
  autoSendEnabled,
  title = 'Edit queue item',
  notice,
  sessionId,
  projectPath,
}: QueueItemEditModalProps) {
  // ---- Form state (initialized from the item, edited locally) -----------
  const [type, setType] = useState<QueueItemType>(item.type ?? 'once');
  const initialInterval = splitInterval(item.intervalMs);
  const [intervalValue, setIntervalValue] = useState<number>(initialInterval.value);
  const [intervalUnit, setIntervalUnit] = useState<'sec' | 'min' | 'hour'>(initialInterval.unit);
  const [runAt, setRunAt] = useState<string>(toDatetimeLocal(item.runAt));
  const [mainText, setMainText] = useState<string>(item.text);
  const [beforeChain, setBeforeChain] = useState<ChainStep[]>(
    (item.beforeChain ?? []).map((s) => ({ ...s })),
  );
  const [afterChain, setAfterChain] = useState<ChainStep[]>(
    (item.afterChain ?? []).map((s) => ({ ...s })),
  );
  /** Time-of-day exclusion windows — only used for type='loop'. */
  const [excludeWindows, setExcludeWindows] = useState<ExcludeWindow[]>(
    (item.excludeWindows ?? []).map((w) => ({ ...w })),
  );
  /** Daily start-time clamp — loop only. Empty string = no clamp. */
  const [firstFireOfDay, setFirstFireOfDay] = useState<string | undefined>(
    item.firstFireOfDay,
  );
  /** Image attachments sent with the main prompt — paste / pick / remove here. */
  const [images, setImages] = useState<QueueImageAttachment[]>(
    (item.images ?? []).map((img) => ({ ...img })),
  );
  /** The attached photo open full size (a tap or click on its thumbnail), or null. */
  const [viewingImage, setViewingImage] = useState<QueueImageAttachment | null>(null);
  const closeImage = useCallback(() => setViewingImage(null), []);

  const overlayRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  /** On a phone the editor takes the whole screen (AASC-18), is portaled out of
   *  the panel so no ancestor can clip it, and "Delete item" asks first. */
  const isMobile = useIsMobile();
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  /** Which snippet picker is open, and where it inserts. `null` = none.
   *  `target` is 'main' for the MAIN prompt, or a chain side, in which case the
   *  pick appends a NEW step rather than editing an existing one. */
  const [snippetPicker, setSnippetPicker] = useState<{
    anchor: HTMLElement;
    target: 'main' | 'before' | 'after';
  } | null>(null);
  const saveSnippet = usePromptSnippetStore((s) => s.save);
  const snippetTexts = usePromptSnippetStore((s) => s.snippets);

  /** Which chain side's "Set effort…" menu is open. `null` = none. Only one of this
   *  and `snippetPicker` is ever open — both are portaled menus off the same row. */
  const [effortPicker, setEffortPicker] = useState<{
    anchor: HTMLElement;
    target: 'before' | 'after';
  } | null>(null);
  /** Which chain side's "Set model…" menu is open. At most one of the three menus
   *  (saved, effort, model) is open at a time. */
  const [modelPicker, setModelPicker] = useState<{
    anchor: HTMLElement;
    target: 'before' | 'after';
  } | null>(null);
  /** `/effort` and `/model <name>` are Claude Code commands; Codex has no `/effort`,
   *  and its `/model` is a different picker. A session that is
   *  not in the store yet counts as Claude, the same default the autocomplete uses. */
  const supportsEffort = useSessionStore((s) => {
    const session = s.sessions.get(sessionId);
    return !session || detectCli(session) !== 'codex';
  });

  /** Keep a prompt box's current text in the reusable library. */
  const handleKeepText = useCallback(
    async (text: string) => {
      const result = await saveSnippet(text);
      if (result.id == null) {
        showToast(
          text.trim() ? 'Could not save that prompt' : 'Nothing to save yet',
          text.trim() ? 'error' : 'info',
          2000,
        );
      } else if (result.duplicate) {
        showToast('Already in saved prompts', 'info', 1500);
      } else {
        showToast('Saved for reuse', 'info', 1500);
      }
    },
    [saveSnippet],
  );

  /** Filled-bookmark test, so a kept box reads the same as a filled ★. */
  const isKept = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      return trimmed.length > 0 && snippetTexts.some((s) => s.text === trimmed);
    },
    [snippetTexts],
  );

  const toggleSnippetPicker = useCallback(
    (anchor: HTMLElement, target: 'main' | 'before' | 'after') => {
      setEffortPicker(null);
      setModelPicker(null);
      setSnippetPicker((prev) =>
        prev && prev.target === target ? null : { anchor, target },
      );
    },
    [],
  );

  const toggleEffortPicker = useCallback(
    (anchor: HTMLElement, target: 'before' | 'after') => {
      setSnippetPicker(null);
      setModelPicker(null);
      setEffortPicker((prev) =>
        prev && prev.target === target ? null : { anchor, target },
      );
    },
    [],
  );

  const toggleModelPicker = useCallback(
    (anchor: HTMLElement, target: 'before' | 'after') => {
      setSnippetPicker(null);
      setEffortPicker(null);
      setModelPicker((prev) =>
        prev && prev.target === target ? null : { anchor, target },
      );
    },
    [],
  );

  // As many as fit the prompt's caps (10 images, ~6 MB together; Oct 21 2026, was a silent 5).
  const addImages = useCallback((files: File[]) => {
    if (files.length === 0) return;
    void filesToImages(files).then((imgs) => {
      // The note reads the images on show; the state takes the latest (two quick adds both count).
      const note = addImagesToPrompt(images, imgs).message;
      setImages((prev) => addImagesToPrompt(prev, imgs).images);
      if (note) showToast(note, 'warning');
    });
  }, [images]);

  const handlePasteImages = useCallback(
    (e: React.ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          const f = items[i].getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length === 0) return;
      e.preventDefault();
      addImages(files);
    },
    [addImages],
  );

  const handleImagePick = useCallback(() => {
    imageInputRef.current?.click();
  }, []);

  const handleImageFiles = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      addImages(Array.from(e.target.files ?? []));
      e.target.value = ''; // allow re-selecting the same file
    },
    [addImages],
  );

  // The phone picker reads photos asynchronously: it asks for the images as they are then
  // (one removed meanwhile stays removed), as the compose box reads its draft again.
  const imagesRef = useRef(images);
  useEffect(() => { imagesRef.current = images; }, [images]);
  const getImages = useCallback(() => imagesRef.current, []);
  const addPickedImages = useCallback((picked: QueueImageAttachment[]) => {
    setImages((prev) => addImagesToPrompt(prev, picked).images);
  }, []);
  const addVideoPath = useCallback((path: string) => {
    setMainText((prev) => withVideoPaths(prev, [path]));
  }, []);

  const handleRemoveImage = useCallback((idx: number) => {
    setImages((prev) => prev.filter((_, i) => i !== idx));
  }, []);

  // ESC to close — but never while a snippet, effort or model picker (or a photo) is open, so
  // the topmost layer closes first. `stopPropagation` cannot achieve this: the picker also
  // listens on `document`, and stopping propagation does NOT suppress a sibling
  // listener on the SAME node (that would need stopImmediatePropagation, whose
  // effect depends on registration order). Gating on the state is the only
  // order-independent fix. Same layering pattern as QueueHistorySheet.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (snippetPicker || effortPicker || modelPicker || confirmingDelete || viewingImage) return;
        e.stopPropagation();
        onClose();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, snippetPicker, effortPicker, modelPicker, confirmingDelete, viewingImage]);

  const handleOverlayClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === overlayRef.current) onClose();
    },
    [onClose],
  );

  // ---- Chain step manipulation (immutable updates) ----------------------
  const addStep = (which: 'before' | 'after') => {
    const setter = which === 'before' ? setBeforeChain : setAfterChain;
    setter((prev) => [...prev, { id: newStepId(), text: '' }]);
  };
  /** A picked effort level lands as a NEW ordinary step, like a saved prompt does. */
  const addEffortStep = (which: 'before' | 'after', level: EffortLevel) => {
    const setter = which === 'before' ? setBeforeChain : setAfterChain;
    setter((prev) => [...prev, { id: newStepId(), text: effortStepText(level) }]);
  };
  /** A picked model lands the same way, as a NEW `/model <name>` step. */
  const addModelStep = (which: 'before' | 'after', model: ModelOption) => {
    const setter = which === 'before' ? setBeforeChain : setAfterChain;
    setter((prev) => [...prev, { id: newStepId(), text: modelStepText(model) }]);
  };
  const updateStep = (which: 'before' | 'after', stepId: number, text: string) => {
    const setter = which === 'before' ? setBeforeChain : setAfterChain;
    setter((prev) => prev.map((s) => (s.id === stepId ? { ...s, text } : s)));
  };
  const removeStep = (which: 'before' | 'after', stepId: number) => {
    const setter = which === 'before' ? setBeforeChain : setAfterChain;
    setter((prev) => prev.filter((s) => s.id !== stepId));
  };
  const moveStep = (which: 'before' | 'after', stepId: number, delta: -1 | 1) => {
    const setter = which === 'before' ? setBeforeChain : setAfterChain;
    setter((prev) => {
      const idx = prev.findIndex((s) => s.id === stepId);
      const newIdx = idx + delta;
      if (idx < 0 || newIdx < 0 || newIdx >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(newIdx, 0, moved);
      return next;
    });
  };

  // ---- Exclude-window manipulation (loops only) ------------------------
  const addExcludeWindow = () => {
    setExcludeWindows((prev) => [
      ...prev,
      { id: newStepId(), startHHMM: '00:00', endHHMM: '09:00' },
    ]);
  };
  const updateExcludeWindow = (
    id: number,
    field: 'startHHMM' | 'endHHMM',
    value: string,
  ) => {
    setExcludeWindows((prev) =>
      prev.map((w) => (w.id === id ? { ...w, [field]: value } : w)),
    );
  };
  const removeExcludeWindow = (id: number) => {
    setExcludeWindows((prev) => prev.filter((w) => w.id !== id));
  };

  // ---- Save handler ----------------------------------------------------
  const handleSave = () => {
    const trimmedMain = mainText.trim();
    if (!trimmedMain) {
      // Main prompt is required — skip save (HTML5 validation also catches this)
      return;
    }
    // Filter out empty chain steps so the user doesn't accidentally fire blanks.
    const cleanBefore = beforeChain
      .map((s) => ({ ...s, text: s.text.trim() }))
      .filter((s) => s.text.length > 0);
    const cleanAfter = afterChain
      .map((s) => ({ ...s, text: s.text.trim() }))
      .filter((s) => s.text.length > 0);

    const patch: Partial<QueueItem> = {
      type,
      text: trimmedMain,
      images: images.length > 0 ? [...images] : undefined,
      beforeChain: cleanBefore.length > 0 ? cleanBefore : undefined,
      afterChain: cleanAfter.length > 0 ? cleanAfter : undefined,
    };

    // Type-specific scheduling fields.
    if (type === 'loop') {
      const unitMs =
        intervalUnit === 'sec' ? 1000 : intervalUnit === 'min' ? 60_000 : 3_600_000;
      const intervalMs = Math.max(1, intervalValue) * unitMs;
      patch.intervalMs = intervalMs;
      // Preserve existing nextFireAt if it's still ahead; otherwise reset.
      if (!item.nextFireAt || item.nextFireAt < Date.now()) {
        patch.nextFireAt = Date.now() + intervalMs;
      }
      patch.runAt = undefined;
      // Persist exclude windows (drop empty/invalid rows).
      const cleanWindows = excludeWindows.filter(
        (w) => w.startHHMM && w.endHHMM && w.startHHMM !== w.endHHMM,
      );
      patch.excludeWindows = cleanWindows.length > 0 ? cleanWindows : undefined;
      patch.firstFireOfDay = firstFireOfDay || undefined;
    } else if (type === 'schedule') {
      const parsed = runAt ? Date.parse(runAt) : NaN;
      const runAtMs = Number.isNaN(parsed) ? Date.now() + 60_000 : parsed;
      patch.runAt = runAtMs;
      patch.nextFireAt = runAtMs;
      patch.intervalMs = undefined;
      // Schedule items ignore the daily clamp by design (they have an explicit runAt).
      patch.firstFireOfDay = undefined;
    } else {
      // 'once' — clear timing fields, force priority sort to 0. We deliberately
      // do NOT clear excludeWindows here so the user can flip type back to
      // 'loop' later without losing their configured pause hours.
      patch.intervalMs = undefined;
      patch.runAt = undefined;
      patch.nextFireAt = 0;
      patch.firstFireOfDay = undefined;
    }

    if (onSave(patch) === false) return;
    onClose();
  };

  const renderChainList = (
    which: 'before' | 'after',
    chain: ChainStep[],
    label: string,
    hint: string,
  ) => (
    <div className={styles.chainSection}>
      <div className={styles.chainSectionHeader}>
        <span className={styles.chainSectionLabel}>{label}</span>
        <span className={styles.chainSectionHint}>{hint}</span>
      </div>
      {chain.length === 0 ? (
        <div className={styles.chainEmpty}>No steps yet.</div>
      ) : (
        chain.map((step, idx) => (
          <div key={step.id} className={styles.chainStepRow}>
            <span className={styles.chainStepIdx}>{idx + 1}</span>
            <AutocompleteTextarea
              className={styles.chainStepTextarea}
              value={step.text}
              onChange={(next) => updateStep(which, step.id, next)}
              sessionId={sessionId}
              projectPath={projectPath}
              placeholder={which === 'before' ? 'Run before main…' : 'Run after main…'}
              rows={1}
              ariaLabel={which === 'before' ? 'Before-chain step' : 'After-chain step'}
            />
            <button
              className={styles.chainStepBtn}
              onClick={() => moveStep(which, step.id, -1)}
              disabled={idx === 0}
              title="Move up"
            >
              ↑
            </button>
            <button
              className={styles.chainStepBtn}
              onClick={() => moveStep(which, step.id, 1)}
              disabled={idx === chain.length - 1}
              title="Move down"
            >
              ↓
            </button>
            {/* Keep this step's text for reuse. Chain steps are the highest-value
                snippets — they're usually a whole reusable command (`/compact`,
                `/context`) rather than a one-off prompt. */}
            <button
              className={`${styles.chainStepBtn} ${styles.chainStepIconBtn}${isKept(step.text) ? ` ${styles.chainStepIconBtnOn}` : ''}`}
              onClick={() => { void handleKeepText(step.text); }}
              disabled={!step.text.trim()}
              title={
                isKept(step.text)
                  ? 'Already in saved prompts'
                  : 'Keep this step for reuse'
              }
              aria-label="Keep step for reuse"
            >
              <BookmarkIcon filled={isKept(step.text)} />
            </button>
            <button
              className={`${styles.chainStepBtn} ${styles.chainStepDel}`}
              onClick={() => removeStep(which, step.id)}
              title="Delete step"
            >
              ✕
            </button>
          </div>
        ))
      )}
      <div className={styles.chainSectionActions}>
        <button className={styles.chainAddBtn} onClick={() => addStep(which)}>
          + Add {which}-step
        </button>
        {/* Insert lands as a NEW step, so there's no "which box does this go
            into?" ambiguity when a section already has several steps. Left-
            aligned placement: this button sits at the left of a wide modal, and
            the default right-alignment would push the menu off-screen and leave
            it clamped to the viewport pad, visually detached from its trigger. */}
        <span className={styles.chainPickerGroup}>
          <button
            className={`${styles.chainAddBtn} ${styles.chainFromSavedBtn}`}
            {...{ [SNIPPET_TRIGGER_ATTR]: which }}
            onClick={(e) => toggleSnippetPicker(e.currentTarget, which)}
            aria-haspopup="dialog"
            aria-expanded={snippetPicker?.target === which}
            title="Add a step from your saved prompts"
          >
            <BookmarkStackIcon />
            From saved…
          </button>
          {supportsEffort && (
            <button
              className={`${styles.chainAddBtn} ${styles.chainEffortBtn}`}
              {...{ [EFFORT_TRIGGER_ATTR]: which }}
              onClick={(e) => toggleEffortPicker(e.currentTarget, which)}
              aria-haspopup="menu"
              aria-expanded={effortPicker?.target === which}
              title={
                which === 'before'
                  ? 'Run this prompt at a chosen effort level'
                  : 'Set the effort level again after the prompt'
              }
            >
              <EffortIcon />
              Set effort…
            </button>
          )}
          {supportsEffort && (
            <button
              className={`${styles.chainAddBtn} ${styles.chainModelBtn}`}
              {...{ [MODEL_TRIGGER_ATTR]: which }}
              onClick={(e) => toggleModelPicker(e.currentTarget, which)}
              aria-haspopup="menu"
              aria-expanded={modelPicker?.target === which}
              title={
                which === 'before'
                  ? 'Run this prompt on a chosen model'
                  : 'Switch the model again after the prompt'
              }
            >
              <ModelIcon />
              Set model…
            </button>
          )}
        </span>
      </div>
    </div>
  );

  const editor = (
    <div
      ref={overlayRef}
      // On a phone it also wears the phone's dress, like the session queue it opens from:
      // portaled to <body>, it sits outside Info's dressed page.
      className={`${styles.chainModalOverlay}${isMobile ? ` ${styles.chainModalPhone} ${dress.dress}` : ''}`}
      onClick={handleOverlayClick}
      data-queue-edit={isMobile ? 'fullscreen' : 'dialog'}
    >
      <div className={styles.chainModalPanel} role="dialog" aria-modal="true" aria-label={title}>
        <div className={styles.chainModalHeader}>
          <h3>{title}</h3>
          <button className={styles.chainCloseBtn} onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div role="status">{notice && <p className={styles.chainModalNotice}>{notice}</p>}</div>

        <div className={styles.chainModalBody}>
          {/* Type selector */}
          <div className={styles.chainTypeRow}>
            <span className={styles.chainTypeLabel}>Type</span>
            <div className={styles.queueTypePills}>
              {(['once', 'loop', 'schedule'] as QueueItemType[]).map((t) => {
                const disabled = !autoSendEnabled && t !== 'once';
                return (
                  <button
                    key={t}
                    className={`${styles.queueTypePill}${type === t ? ` ${styles.queueTypePillActive}` : ''}${disabled ? ` ${styles.queueTypePillDisabled}` : ''}`}
                    onClick={() => { if (!disabled) setType(t); }}
                    disabled={disabled}
                    title={disabled ? 'Auto-send is OFF — enable it on the queue header to use this mode' : undefined}
                  >
                    <QueueTypeLabel type={t} />
                  </button>
                );
              })}
            </div>
            {type === 'loop' && (
              <span className={styles.queueIntervalGroup}>
                every
                <input
                  type="number"
                  min={1}
                  className={styles.queueIntervalInput}
                  value={intervalValue}
                  onChange={(e) => setIntervalValue(Math.max(1, Number(e.target.value) || 1))}
                />
                <select
                  className={styles.queueIntervalUnit}
                  value={intervalUnit}
                  onChange={(e) => setIntervalUnit(e.target.value as 'sec' | 'min' | 'hour')}
                >
                  <option value="sec">sec</option>
                  <option value="min">min</option>
                  <option value="hour">hour</option>
                </select>
                <span
                  className={styles.dailyStartLabel}
                  title="Optional. When set, this loop won't fire before this local clock time on any given day."
                >
                  first fire each day
                </span>
                <TimePicker12
                  value={firstFireOfDay}
                  onChange={(next) => setFirstFireOfDay(next)}
                  allowEmpty
                  ariaLabel="First fire of day"
                />
              </span>
            )}
            {type === 'schedule' && (
              <span className={styles.queueScheduleGroup}>
                at
                <input
                  type="datetime-local"
                  className={styles.queueScheduleInput}
                  value={runAt}
                  onChange={(e) => setRunAt(e.target.value)}
                />
              </span>
            )}
          </div>

          {/* Before chain — available to every type. The scheduler's chain
              machinery (getActiveStep / advanceChain) is type-agnostic, so a
              'once' item runs before→main→after and is then removed. */}
          {renderChainList('before', beforeChain, 'Before chain', 'Runs first, in order')}

          {/* Main prompt */}
          <div className={styles.chainSection}>
            <div className={styles.chainSectionHeader}>
              <span className={styles.chainSectionLabel}>Main prompt</span>
              <span className={styles.chainSectionHint}>Required</span>
            </div>
            <AutocompleteTextarea
              className={styles.chainMainTextarea}
              value={mainText}
              onChange={setMainText}
              sessionId={sessionId}
              projectPath={projectPath}
              placeholder="What should this trigger send to the session? (Cmd+V to paste an image)"
              rows={3}
              autoFocus
              ariaLabel="Main prompt"
              onPaste={handlePasteImages}
            />
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*,.pdf,.txt,.md,.json,.csv,.xml,.yaml,.yml,.log"
              multiple
              style={{ display: 'none' }}
              onChange={handleImageFiles}
            />
            <div className={styles.queueEditImageRow}>
              {isMobile ? (
                // Nov 7 2026: the desktop paperclip read a phone photo at full size and had no camera.
                <Suspense fallback={null}>
                  <PhotoPickButtons
                    count={images.length}
                    buttonClassName={`${styles.toolbarBtn} ${styles.queueAttachBtn}`}
                    getImages={getImages}
                    onImages={addPickedImages}
                    onVideoPath={addVideoPath}
                  />
                </Suspense>
              ) : (
              <button
                type="button"
                className={`${styles.toolbarBtn} ${styles.queueAttachBtn}`}
                onClick={handleImagePick}
                title="Attach images"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </button>
              )}
              <button
                type="button"
                className={`${styles.toolbarBtn} ${styles.queueSnippetBtn}${isKept(mainText) ? ` ${styles.queueSnippetBtnOn}` : ''}`}
                onClick={() => { void handleKeepText(mainText); }}
                disabled={!mainText.trim()}
                title={
                  isKept(mainText)
                    ? 'Already in saved prompts'
                    : 'Keep this prompt for reuse in any prompt box'
                }
                aria-label="Keep prompt for reuse"
              >
                <BookmarkIcon filled={isKept(mainText)} />
              </button>
              <button
                type="button"
                className={`${styles.toolbarBtn} ${styles.queueSnippetBtn}`}
                {...{ [SNIPPET_TRIGGER_ATTR]: 'main' }}
                onClick={(e) => toggleSnippetPicker(e.currentTarget, 'main')}
                aria-haspopup="dialog"
                aria-expanded={snippetPicker?.target === 'main'}
                title="Insert a saved prompt"
                aria-label="Insert a saved prompt"
              >
                <BookmarkStackIcon />
              </button>
              {images.length > 0 && (
                <div className={styles.queueComposeImages}>
                  {images.map((img, i) => (
                    <div key={i} className={styles.queueImageThumb}>
                      <button
                        type="button"
                        className={styles.queueImageView}
                        onClick={() => setViewingImage(img)}
                        title={`View ${img.name}`}
                        aria-label={`View ${img.name}`}
                      >
                        <img src={img.dataUrl} alt={img.name} />
                      </button>
                      <button
                        type="button"
                        className={styles.queueImageRemove}
                        onClick={() => handleRemoveImage(i)}
                        title="Remove image"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* After chain — see the BEFORE-chain note above; not type-scoped. */}
          {renderChainList('after', afterChain, 'After chain', 'Runs last, in order')}

          {/* Exclude windows — loop only. Each row defines a time-of-day
              range where the loop is paused (in local time). Multiple rows
              are OR'd. Windows that cross midnight (start > end) are
              supported. */}
          {type === 'loop' && (
            <div className={styles.chainSection}>
              <div className={styles.chainSectionHeader}>
                <span className={styles.chainSectionLabel}>Exclude windows</span>
                <span className={styles.chainSectionHint}>
                  Don&apos;t fire during these time ranges (local time) — adds to the session&apos;s quiet hours.
                </span>
              </div>
              {excludeWindows.length === 0 ? (
                <div className={styles.chainEmpty}>No exclusions — loop runs 24/7.</div>
              ) : (
                excludeWindows.map((w) => {
                  const wraps = w.startHHMM && w.endHHMM && w.startHHMM > w.endHHMM;
                  const invalid = w.startHHMM === w.endHHMM;
                  return (
                    <div key={w.id} className={styles.excludeWindowRow}>
                      <TimePicker12
                        value={w.startHHMM || '00:00'}
                        onChange={(next) =>
                          updateExcludeWindow(w.id, 'startHHMM', next ?? '00:00')
                        }
                        ariaLabel="Window start"
                      />
                      <span className={styles.excludeWindowArrow}>→</span>
                      <TimePicker12
                        value={w.endHHMM || '00:00'}
                        onChange={(next) =>
                          updateExcludeWindow(w.id, 'endHHMM', next ?? '00:00')
                        }
                        ariaLabel="Window end"
                      />
                      {wraps && (
                        <span className={styles.excludeWindowHint} title="Wraps past midnight">
                          ↺ overnight
                        </span>
                      )}
                      {invalid && (
                        <span
                          className={styles.excludeWindowInvalid}
                          title="Start and end are equal — this window will be ignored"
                        >
                          ⚠ invalid
                        </span>
                      )}
                      <button
                        className={`${styles.chainStepBtn} ${styles.chainStepDel}`}
                        onClick={() => removeExcludeWindow(w.id)}
                        title="Delete window"
                      >
                        ✕
                      </button>
                    </div>
                  );
                })
              )}
              <button className={styles.chainAddBtn} onClick={addExcludeWindow}>
                + Add exclusion window
              </button>
            </div>
          )}

          {/* Stats footer */}
          {((item.totalFires ?? 0) > 0 || item.lastFiredAt) && (
            <div className={styles.chainStats}>
              {item.totalFires ? `Fires: ${item.totalFires}` : ''}
              {item.lastFiredAt
                ? `  ·  Last fired: ${new Date(item.lastFiredAt).toLocaleString()}`
                : ''}
            </div>
          )}
        </div>

        <div className={styles.chainModalFooter}>
          {onDelete ? (
            <button
              className={`${styles.chainBtn} ${styles.chainBtnDanger}`}
              onClick={isMobile ? () => setConfirmingDelete(true) : onDelete}
            >
              Delete item
            </button>
          ) : (
            <span />
          )}
          <div className={styles.chainModalFooterRight}>
            <button className={styles.chainBtn} onClick={onClose}>
              Cancel
            </button>
            <button
              className={`${styles.chainBtn} ${styles.chainBtnPrimary}`}
              onClick={handleSave}
              disabled={!mainText.trim()}
            >
              Save
            </button>
          </div>
        </div>
      </div>

      {/* One picker for the whole modal — it's portaled to <body>, so it renders
          outside `.chainModalBody`'s scroll box regardless of which trigger
          opened it. MAIN replaces nothing (append), a chain side appends a new
          step. */}
      {snippetPicker && (
        <PromptSnippetPicker
          anchor={snippetPicker.anchor}
          align={snippetPicker.target === 'main' ? 'right' : 'left'}
          onInsert={(text) => {
            if (snippetPicker.target === 'main') {
              setMainText((prev) => appendSnippet(prev, text));
            } else {
              const setter =
                snippetPicker.target === 'before' ? setBeforeChain : setAfterChain;
              setter((prev) => [...prev, { id: newStepId(), text }]);
            }
          }}
          onClose={() => setSnippetPicker(null)}
        />
      )}
      {effortPicker && (
        <EffortStepPicker
          // Keyed by side: moving from the BEFORE trigger to the AFTER one must remount, or
          // the instance stays "placed" and never moves focus into its new menu.
          key={effortPicker.target}
          anchor={effortPicker.anchor}
          align="left"
          onPick={(level) => addEffortStep(effortPicker.target, level)}
          onClose={() => setEffortPicker(null)}
        />
      )}
      {modelPicker && (
        <ModelStepPicker
          // Keyed by side for the same reason as the effort picker: a move between
          // triggers must remount so focus lands in the new menu.
          key={modelPicker.target}
          anchor={modelPicker.anchor}
          align="left"
          onPick={(model) => addModelStep(modelPicker.target, model)}
          onClose={() => setModelPicker(null)}
        />
      )}
      {/* Portaled to <body> one z-index above the editor (itself portaled there on a phone);
          closing it leaves the editor and its edits as they were. */}
      {viewingImage && (
        <ImagePreview src={viewingImage.dataUrl} name={viewingImage.name} onClose={closeImage} />
      )}
      {isMobile && (
        <ConfirmSheet
          open={confirmingDelete}
          title="Delete this prompt?"
          message="It leaves the queue on every device, with its before and after steps."
          confirmLabel="Delete"
          danger
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            onDelete?.();
          }}
        />
      )}
    </div>
  );

  return isMobile ? createPortal(editor, document.body) : editor;
}
