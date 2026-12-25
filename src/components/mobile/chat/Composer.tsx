/**
 * Composer — the session's message box on the phone (AASC-42), and under the desktop's Formatted view.
 *
 *   ┌────────────────────────────────────────────────┐
 *   │ Reply to Claude…                                │       grows to 6 lines
 *   │ ＋  P                         mic  ■  (Q)  (↑)  │
 *   └────────────────────────────────────────────────┘
 *   ● 9:34   ⧉ 3   2/5                         ◔ 58%          ComposerChips
 *
 * - Send goes to the agent now, also while it works; Q adds to the session's queue (Dec 24 2026: two fixed buttons, no
 *   long press). While a card waits, Send is its answer (lib/chat/composerAction).
 * - The box empties once the Mac has the message (useComposerDelivery). One the agent didn't take is said above it
 *   (NotTakenLine) and waits first in the queue.
 * - The draft is kept per session on this phone (composerDraftStore).
 * - ＋: photo library, camera, saved prompt, command, file. A "/" word under the caret (or "$" on Codex) lists the
 *   matching commands and skills above the box (ComposerSuggestions, Oct 21 2026); "@" typed at a word start opens a
 *   file of the session's project. /model and /effort open their choices as a sheet.
 * - P sends the quick reply (QuickReplyButton); off while a card waits (Send would deny it).
 * - While another device drives, the box is off and says who, with Take control.
 */
import { useCallback, useLayoutEffect, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type KeyboardEvent, type RefObject } from 'react';
import type { Session } from '@/types';
import { CloseIcon, InfoIcon } from '../kit/kitIcons';
import { useControlBaton } from '@/hooks/useControlBaton';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { DEFAULT_AUTOMATION, useQueueStore, type QueueItem } from '@/stores/queueStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { getClientId } from '@/lib/deviceIdentity';
import { detectCli } from '@/lib/cliDetect';
import { entryToken, type CommandEntry } from '@/lib/commandIndex';
import { insertSuggestion } from '@/lib/phoneSuggestions';
import { insertDictation } from '@/lib/phoneDictation';
import { usePhoneDictation } from '@/hooks/usePhoneDictation';
import { filesOf } from '@/lib/chat/composerFiles';
import { resolveRuntimeDisplay } from '@/lib/sessionRuntime';
import { formatModelLabel } from '@/lib/modelLabel';
import { composerAction, macWindowOpen, pickerSheetFor } from '@/lib/chat/composerAction';
import { queueWaiting } from '@/lib/chat/queueWaiting';
import type { WaitingCard } from '@/lib/chat/waitingCardModel';
import { useQuickReply } from '@/lib/chat/quickReply';
import { isCompacting, isFinishingUp, owesProceed } from '@/lib/sessionStatusStyle';
import DrivingBanner from './DrivingBanner';
import CommandSheet from './CommandSheet';
import FilePickerSheet from './FilePickerSheet';
import ModelEffortSheet from './ModelEffortSheet';
import UsageSheet from './UsageSheet';
import SavedPromptSheet from './SavedPromptSheet';
import QuickReplySheet from './QuickReplySheet';
import QuickReplyButton from './QuickReplyButton';
import ComposerAttachments from './ComposerAttachments';
import ComposerChips from './ComposerChips';
import ComposerPlusSheet from './ComposerPlusSheet';
import ComposerSuggestions from './ComposerSuggestions';
import NotTakenLine from './NotTakenLine';
import StopButton from './StopButton';
import DictateButton from '../DictateButton';
import { sendStatusLine } from './usePromptSender';
import { useComposerDelivery } from './useComposerDelivery';
import { useComposerMedia } from './useComposerMedia';
import { useComposerSheet } from './useComposerSheet';
import { useDriverName } from './useDriverName';
import { AtIcon, PlusIcon, SendIcon, SlashIcon } from './chatIcons';
import styles from '@/styles/modules/mobile/Composer.module.css';

export interface ComposerProps {
  session: Session;
  /** The waiting card on show, if any (it changes what Send means). */
  card: WaitingCard | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /**
   * The desktop Formatted view (Dec 4 2026): this window sends the queue, so no "Sent when AASC is open on
   * your Mac" note; pasted or dropped files upload to this Mac; and a command that opens the CLI's own
   * screen (`/mcp`) goes to the terminal, which the view switches to.
   */
  desktop?: ComposerDesktop;
}

export interface ComposerDesktop {
  /** Type `command` into the terminal and show the terminal. */
  runInTerminal: (command: string) => void;
}

/** A stable empty queue, so the selector keeps its reference (zustand bails out on equality). */
const NO_ITEMS: readonly QueueItem[] = [];
const MAX_LINES = 6;
/** The smallest phones: ＋, the mic, ■, Q and Send fill the row, so P is in ＋ (Composer.module.css hides its button). */
const TINY_PHONE = '(max-width: 339px)';

export default function Composer({ session, card, inputRef, desktop }: ComposerProps) {
  const sessionId = session.sessionId;
  const cli = detectCli(session);
  const cliName = cli === 'codex' ? 'Codex' : cli === 'claude' ? 'Claude' : 'the agent';
  const draft = useComposerDraftStore((s) => s.drafts[sessionId] ?? '');
  const setDraft = useComposerDraftStore((s) => s.setDraft);
  const appendToDraft = useComposerDraftStore((s) => s.appendToDraft);
  const media = useComposerMedia(sessionId, inputRef, !!desktop);
  const { addFiles } = media;
  const baton = useControlBaton(sessionId);
  const driver = useDriverName(baton.holder?.clientId, baton.holder?.label);
  const received = usePresenceStore((s) => s.received);
  const workspaceWriter = usePresenceStore((s) => s.workspaceWriter);
  const devices = usePresenceStore((s) => s.devices);
  // The desktop window is the Mac's own: it fires the queue (presenceManager's workspace writer).
  const windowOpen = !!desktop || macWindowOpen({ received, workspaceWriter, devices }, getClientId());
  const queueItems = useQueueStore((s) => s.queues.get(sessionId) ?? NO_ITEMS);
  // Working, compacting or finishing up: the status chip leads the chips row and ■ Stop sits
  // beside the send button (Nov 13 2026: they replaced the working strip above the box).
  const busy = session.status === 'working' || session.status === 'prompting' || isCompacting(session) || isFinishingUp(session);
  const [stopError, setStopError] = useState<string | null>(null);
  // A failed Stop belongs to its turn: cleared when the agent stops being busy, or the next
  // prompt would bring the old error (and its alert) back.
  const [wasBusy, setWasBusy] = useState(busy);
  if (busy !== wasBusy) {
    setWasBusy(busy);
    if (!busy) setStopError(null);
  }
  const automation = useQueueStore((s) => s.automation.get(sessionId) ?? DEFAULT_AUTOMATION);
  const { sheet, setSheet, closeSheet, openModel } = useComposerSheet(sessionId);
  // The box as state too, for ComposerSuggestions (set once, on mount: never on a keystroke).
  const [boxEl, setBoxEl] = useState<HTMLTextAreaElement | null>(null);
  const boxRef = useCallback((el: HTMLTextAreaElement | null) => {
    inputRef.current = el;
    setBoxEl(el);
  }, [inputRef]);

  const text = draft.replace(/\s+$/, '');
  // A photo is a prompt on its own (Nov 8 2026): it types just the image path. Videos still need text.
  const hasContent = text.trim() !== '' || media.images.length > 0;
  const decision = composerAction({
    status: session.status,
    startHeard: session.startHeard,
    cli,
    hasContent,
    spectator: baton.mode === 'spectator',
    driverLabel: driver,
    // A question only the terminal shows takes one of its own answers: what is typed here is a message, which waits.
    card: card && !card.screen ? { kind: card.kind } : null,
    macWindowOpen: windowOpen,
    queueWaiting: queueWaiting(queueItems, automation),
  });
  const delivery = useComposerDelivery({
    session, decision, text, hasContent, media, onPicker: openModel, runInTerminal: desktop?.runInTerminal,
  });
  const { sending, submit, runCommands, sendReply } = delivery;
  const fieldOff = !!decision.fieldDisabledReason;

  // The quick reply never answers a card ("Deny and tell" would deny the tool call with a "proceed").
  const quickReply = useQuickReply();
  const [quickOpen, setQuickOpen] = useState(false);
  const quickBlocked = card && !fieldOff
    ? 'Answer the card first'
    : sending ? 'Still sending the last message' : decision.fieldDisabledReason ?? decision.blockedReason ?? null;
  const sendQuickReply = useCallback(() => void sendReply({ text: quickReply }), [sendReply, quickReply]);
  const tiny = useMediaQuery(TINY_PHONE);

  // Claude's suggested next prompt (server/promptSuggestionCapture.ts), offered only in an empty box
  // this phone may type into: the placeholder shows it, the chip fills it in to edit or send.
  const suggestion = !fieldOff && !card && draft === '' ? session.promptSuggestion?.text ?? null : null;
  const runtime = resolveRuntimeDisplay(session);
  const modelLabel = runtime ? [runtime.model, runtime.effort].filter(Boolean).join(' · ') : cli === 'codex' && session.model ? formatModelLabel(session.model) : null;

  // Grow with the text up to six lines, then scroll inside.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const style = window.getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 22;
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, line * MAX_LINES + padding)}px`;
  }, [draft, inputRef]);

  const focusAt = useCallback((caret: number) => {
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  }, [inputRef]);

  const insertToken = useCallback((token: string, start: number | null) => {
    const el = inputRef.current;
    const current = useComposerDraftStore.getState().drafts[sessionId] ?? '';
    const caret = el?.selectionStart ?? current.length;
    const next = insertSuggestion(current, caret, token, start);
    setDraft(sessionId, next.text);
    focusAt(next.caret);
  }, [inputRef, sessionId, setDraft, focusAt]);

  // Tap-to-talk dictation (Nov 16 2026, the app only): the spoken words go in at the caret when the
  // box has the focus, else at the end. They are never sent, and the keyboard is not raised for them.
  const onSpoken = useCallback((spoken: string) => {
    const el = inputRef.current;
    const focused = !!el && document.activeElement === el;
    const current = useComposerDraftStore.getState().drafts[sessionId] ?? '';
    const next = insertDictation(current, focused ? el.selectionStart : null, spoken);
    setDraft(sessionId, next.text);
    if (focused) requestAnimationFrame(() => inputRef.current?.setSelectionRange(next.caret, next.caret));
  }, [inputRef, sessionId, setDraft]);
  const dictation = usePhoneDictation(onSpoken);

  /** Drop a typed "/" or "@" whose sheet was closed for another one. */
  const dropTrigger = useCallback((start: number | null) => {
    if (start === null) return;
    const current = useComposerDraftStore.getState().drafts[sessionId] ?? '';
    if (current[start] === '/' || current[start] === '@') setDraft(sessionId, current.slice(0, start) + current.slice(start + 1));
  }, [sessionId, setDraft]);

  // While another device drives, or the session has ended or is still starting, the Mac would refuse a /model too.
  const modelBlocked = decision.fieldDisabledReason ?? decision.blockedReason ?? decision.chipsBlockedReason;
  const applyCommands = useCallback((commands: string[]) => {
    if (!modelBlocked) void runCommands(commands);
  }, [modelBlocked, runCommands]);

  // ---- The box ----

  const onChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    const caret = e.target.selectionStart ?? value.length;
    const typedOne = value.length === draft.length + 1;
    setDraft(sessionId, value);
    if (!typedOne || caret < 1) return;
    const ch = value[caret - 1];
    const wordStart = caret === 1 || /\s/.test(value[caret - 2]);
    if (!wordStart) return;
    // A typed "/" lists in place (ComposerSuggestions); only "@" opens its sheet.
    if (ch === '@' && session.projectPath) setSheet({ type: 'file', start: caret - 1 });
  };

  // Return is a new line (a phone chat); Cmd/Ctrl+Return sends from a hardware keyboard.
  // Tab in the empty box takes Claude's suggestion, as the desktop Queue tab does (iPad keyboard).
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit('send');
    } else if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && suggestion) {
      e.preventDefault();
      setDraft(sessionId, suggestion);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = filesOf(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    if (sending) return;
    addFiles(files);
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!fieldOff && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const files = filesOf(e.dataTransfer);
    if (fieldOff || sending || files.length === 0) return;
    e.preventDefault();
    addFiles(files);
  };

  // Stable handlers for the sheets (they re-render with every session update).
  const triggerStart = sheet && (sheet.type === 'command' || sheet.type === 'file') ? sheet.start : null;
  const closeToBox = useCallback(() => {
    closeSheet();
    focusAt(inputRef.current?.selectionStart ?? (useComposerDraftStore.getState().drafts[sessionId] ?? '').length);
  }, [closeSheet, focusAt, inputRef, sessionId]);
  const pickCommand = useCallback((entry: CommandEntry) => {
    const picker = pickerSheetFor(entry);
    if (picker) {
      dropTrigger(triggerStart);
      openModel(picker);
      return;
    }
    closeSheet();
    insertToken(entryToken(entry), triggerStart);
  }, [dropTrigger, closeSheet, insertToken, triggerStart, openModel]);
  const pickFile = useCallback((path: string) => {
    closeSheet();
    insertToken(`@${path}`, triggerStart);
  }, [closeSheet, insertToken, triggerStart]);
  const setBoxText = useCallback((next: string) => setDraft(sessionId, next), [sessionId, setDraft]);
  const useSuggestion = useCallback(() => {
    if (!suggestion) return;
    setDraft(sessionId, suggestion);
    inputRef.current?.focus();
  }, [suggestion, sessionId, setDraft, inputRef]);
  // The picker sends the command itself: the typed fragment is already gone from `next`.
  const openPicker = useCallback((focus: 'model' | 'effort', next: string) => {
    setDraft(sessionId, next);
    openModel(focus);
  }, [sessionId, setDraft, openModel]);
  const pickSnippet = useCallback((snippet: string) => {
    appendToDraft(sessionId, snippet);
    focusAt((useComposerDraftStore.getState().drafts[sessionId] ?? '').length);
  }, [appendToDraft, sessionId, focusAt]);

  const { state } = delivery;
  const starting = session.status === 'connecting' || !session.terminalId;
  const line = sendStatusLine(state, cliName, starting);
  // The bubble in the chat and the count under the box say the rest: only a problem or a long wait takes a line here.
  const failed = state.phase === 'failed';
  const shown = failed || state.phase === 'unsure' || (state.phase === 'pending' && (starting || state.slow));
  const boxLocked = fieldOff || sending;
  const waitsForMedia = media.reading || media.videos.uploading;

  const chips = (
    <ComposerChips
      session={session}
      queue={queueItems}
      modelLabel={modelLabel}
      modelBlocked={modelBlocked}
      onUsage={() => setSheet({ type: 'usage' })}
      onModel={desktop ? () => openModel('model') : undefined}
    />
  );

  return (
    <div className={styles.composer} data-testid="composer">
      {/* While a card waits it says who drives, and its answer takes control: no second banner. */}
      {!card && (baton.mode === 'spectator' || baton.mode === 'asked') && <DrivingBanner sessionId={sessionId} />}
      <NotTakenLine session={session} queue={queueItems} />
      {line && (
        <p className={shown ? styles.status : styles.srOnly} data-tone={failed ? 'warning' : undefined} role={failed ? 'alert' : 'status'}>
          <span>{line}</span>
          {(failed || state.phase === 'unsure') && (
            <button type="button" className={styles.dismiss} onClick={delivery.dismiss} aria-label="Dismiss">
              <CloseIcon />
            </button>
          )}
        </p>
      )}
      <ComposerAttachments media={media} locked={sending} />
      {cli && (
        <ComposerSuggestions
          cli={cli}
          projectPath={session.projectPath ?? null}
          text={draft}
          textarea={boxEl}
          disabled={boxLocked}
          onChange={setBoxText}
          onPicker={openPicker}
        />
      )}
      {suggestion && (
        <button type="button" className={styles.suggest} onClick={useSuggestion} aria-label={`Use ${cliName}’s suggestion: ${suggestion}`}>
          <span aria-hidden="true">↳</span> Use suggestion
        </button>
      )}
      <div className={styles.field} data-off={fieldOff ? '' : undefined} onDragOver={onDragOver} onDrop={onDrop}>
        <textarea
          ref={boxRef}
          className={styles.input}
          value={draft}
          onChange={onChange}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          placeholder={decision.fieldDisabledReason ?? suggestion ?? decision.placeholder}
          aria-label={`Message to ${cliName}`}
          disabled={fieldOff}
          readOnly={sending}
          aria-busy={sending || undefined}
          rows={1}
          enterKeyHint="enter"
          autoCapitalize="sentences"
          autoComplete="off"
          spellCheck
          data-testid="composer-input"
        />
        <div className={styles.toolbar} data-long={decision.label === 'Deny and tell' ? '' : undefined}>
          <button type="button" className={styles.tool} onClick={() => setSheet({ type: 'plus' })} aria-label="Add a photo or video, saved prompt, command or file" aria-haspopup="dialog" disabled={boxLocked}>
            <PlusIcon />
          </button>
          {desktop && cli && (
            <button type="button" className={styles.tool} onClick={() => setSheet({ type: 'command', start: null })} aria-label="Commands and skills" aria-haspopup="dialog" disabled={boxLocked}>
              <SlashIcon />
            </button>
          )}
          {desktop && session.projectPath && (
            <button type="button" className={styles.tool} onClick={() => setSheet({ type: 'file', start: null })} aria-label="Mention a file" aria-haspopup="dialog" disabled={boxLocked}>
              <AtIcon />
            </button>
          )}
          <QuickReplyButton reply={quickReply} blocked={quickBlocked} asked={owesProceed(session)} onSend={sendQuickReply} onEdit={() => setQuickOpen(true)} />
          {desktop ? <div className={styles.toolbarChips}>{chips}</div> : <span className={styles.spacer} />}
          <DictateButton dictation={dictation} disabled={boxLocked} className={`${styles.tool} ${styles.mic}`} />
          <StopButton session={session} onError={setStopError} />
          <button
            type="button"
            className={styles.queueBtn}
            aria-label="Add to the queue"
            title={desktop ? 'Add to the queue' : undefined}
            aria-disabled={decision.canQueue && !sending && !waitsForMedia ? undefined : true}
            onClick={() => void submit('queue')}
            data-testid="composer-queue"
          >
            Q
          </button>
          <button
            type="button"
            className={styles.primary}
            data-action={decision.action}
            data-label={decision.label ? '' : undefined}
            data-tone={decision.label === 'Deny and tell' ? 'danger' : undefined}
            aria-label={decision.name}
            title={desktop ? decision.name : undefined}
            aria-disabled={decision.canSend && !sending && !waitsForMedia ? undefined : true}
            aria-busy={sending || undefined}
            onClick={() => void submit('send')}
            data-testid="composer-send"
          >
            {decision.label && <span>{decision.label}</span>}
            {sending ? <span className={styles.sendSpinner} aria-hidden="true" /> : <SendIcon size={18} />}
          </button>
        </div>
      </div>
      {decision.queueNote && <p className={styles.note}><InfoIcon /> {decision.queueNote}</p>}
      {decision.blockedReason && <p className={styles.note}><InfoIcon /> {decision.blockedReason}</p>}
      {busy && stopError && <p className={styles.note} data-tone="error" role="alert"><InfoIcon /> {stopError}</p>}
      {dictation.line && (
        <p className={styles.note} data-tone={dictation.line.tone} role={dictation.line.tone === 'error' ? 'alert' : 'status'} data-testid="dictation-line">
          <InfoIcon /> {dictation.line.text}
        </p>
      )}
      {!desktop && <div className={styles.chips}>{chips}</div>}

      <ComposerPlusSheet
        open={sheet?.type === 'plus'}
        onClose={closeSheet}
        media={media}
        onSaved={() => setSheet({ type: 'saved' })}
        onCommand={cli ? () => setSheet({ type: 'command', start: null }) : undefined}
        onFile={session.projectPath ? () => setSheet({ type: 'file', start: null }) : undefined}
        model={cli ? { label: modelLabel, blocked: modelBlocked, onOpen: () => openModel('model') } : undefined}
        quick={tiny ? { reply: quickReply, blocked: quickBlocked, onSend: sendQuickReply } : undefined}
      />
      {cli && (
        <CommandSheet
          open={sheet?.type === 'command'}
          onClose={closeToBox}
          cli={cli}
          projectPath={session.projectPath}
          onPick={pickCommand}
        />
      )}
      <FilePickerSheet
        open={sheet?.type === 'file'}
        onClose={closeToBox}
        projectPath={session.projectPath}
        onPick={pickFile}
      />
      <UsageSheet
        open={sheet?.type === 'usage'}
        onClose={closeSheet}
        session={session}
        model={modelLabel ? { label: modelLabel, blocked: modelBlocked, onChange: () => openModel('model') } : undefined}
      />
      <ModelEffortSheet
        open={sheet?.type === 'model'}
        onClose={closeSheet}
        session={session}
        focus={sheet?.type === 'model' ? sheet.focus : 'model'}
        onApply={applyCommands}
      />
      <SavedPromptSheet
        open={sheet?.type === 'saved'}
        onClose={closeSheet}
        onPick={pickSnippet}
      />
      <QuickReplySheet open={quickOpen} onClose={() => setQuickOpen(false)} current={quickReply} />
    </div>
  );
}
