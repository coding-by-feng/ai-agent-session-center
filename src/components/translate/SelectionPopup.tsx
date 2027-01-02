/**
 * SelectionPopup — what AI can do with the text someone just selected (redrawn Dec 31 2026).
 *
 *   “ the selected text                     what is being asked about
 *   [Explain] [Translate] [Define]          one click starts it
 *   [ Ask anything about it…      ] [Ask]   the person's own words
 *   Answer in (English) (✓ 简体中文) (More)  one language for all of the above (AnswerLanguagePicker)
 *   Same as session ▾                       the model and effort, folded away
 *
 * Each action forks the origin session, so the AI has its conversation, unless "Inherit conversation context" is off.
 * Colours, radius and face come from the theme's variables only.
 *
 * Surface-agnostic: works on terminals (via xterm extractor) and DOM viewers (via DOM extractor). The parent supplies
 * the originSessionId + extracted selection; this component only handles UI + the spawn API call.
 */
import { plainError } from '@/lib/requestJson';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Tooltip from '@/components/ui/Tooltip';
import AutocompleteTextarea from '@/components/ui/AutocompleteTextarea';
import Combobox from '@/components/ui/Combobox';
import Select from '@/components/ui/Select';
import AnswerLanguagePicker from './AnswerLanguagePicker';
import { useAnswerLanguage, useSettingsStore } from '@/stores/settingsStore';
import { useFloatingSessionsStore } from '@/stores/floatingSessionsStore';
import { useSessionStore } from '@/stores/sessionStore';
import { openFloatWindow, preopenTerminalPopup } from '@/lib/popoutTerminalWindow';
import { showToast } from '@/components/ui/ToastContainer';
import { detectAgentKind } from '@/lib/cliDetect';
import { agentKindInfo } from '@/lib/agentKinds';
import {
  buildFloatingSpawnRequest,
  logFloatingSpawn,
  popupStartsFresh,
  requestFloatingSpawn,
  type SelectionSpawnMode,
} from '@/lib/floatingSpawn';
import { formatModelLabel } from '@/lib/modelLabel';
import { placeSelectionPopup, type PopupSide } from '@/lib/selectionPopupPlacement';
import { useT } from '@/stores/languageStore';
import { EFFORT_LEVELS } from '@/lib/remoteControlName';
import { useClaudeModels } from '@/lib/claudeModels';
import type { ExtractedSelection } from '@/lib/selectionExtractors';
import type { CodexModelOption, ListCodexModelsResponse } from '@/types/api';
import styles from '@/styles/modules/SelectionPopup.module.css';

interface SelectionPopupProps {
  selection: ExtractedSelection;
  originSessionId: string;
  /**
   * The terminal this popup is hosted in, if any. Sent to the server so a popup
   * spawned from inside a floating terminal forks recursively from that
   * terminal's session. Unset on the project-tab markdown viewer (forks from the
   * origin). The main terminal passes its own id → the main session forks itself.
   */
  spawnTerminalId?: string;
  onClose: () => void;
  /**
   * Path of the file the selection came from, when one is known (the project
   * file viewer). Absent for terminal selections. Only the Explain modes use
   * it — they may offer to attach it to the prompt.
   */
  currentFilePath?: string;
}

function ExplainIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="7" cy="7" r="4.5" />
      <line x1="14" y1="14" x2="10.5" y2="10.5" />
    </svg>
  );
}

function TranslateIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {/* Two boxes of text, one turning into the other: no script, so it reads the same in every language */}
      <path d="M2 3 H8" />
      <path d="M2 6 H6" />
      <path d="M8 10 H14" />
      <path d="M10 13 H14" />
      <path d="M11.5 3 C13 3, 14 4, 14 5.5 V6.5" />
      <path d="M12.5 5.5 L14 7 L15.5 5.5" />
      <path d="M4.5 13 C3 13, 2 12, 2 10.5 V9.5" />
      <path d="M0.5 10.5 L2 9 L3.5 10.5" />
    </svg>
  );
}

function DefineIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {/* Open book / dictionary */}
      <path d="M8 4 C6.5 3, 4 3, 2.5 3.5 V12.5 C4 12, 6.5 12, 8 13" />
      <path d="M8 4 C9.5 3, 12 3, 13.5 3.5 V12.5 C12 12, 9.5 12, 8 13" />
      <line x1="8" y1="4" x2="8" y2="13" />
    </svg>
  );
}

export default function SelectionPopup({
  selection,
  originSessionId,
  spawnTerminalId,
  onClose,
  currentFilePath,
}: SelectionPopupProps) {
  const language = useAnswerLanguage();
  const inheritContext = useSettingsStore((s) => s.translationInheritContext);
  // Quick-settings override (Model + Effort row). Blank means "inherit from
  // the origin session" — kept as separate Claude/Codex fields so a Claude
  // alias never lands in a Codex id field or vice versa (see settingsStore.ts).
  const spawnModel = useSettingsStore((s) => s.selectionSpawnModel);
  const spawnCodexModel = useSettingsStore((s) => s.selectionSpawnCodexModel);
  const spawnEffort = useSettingsStore((s) => s.selectionSpawnEffort);
  const spawnTarget = useSettingsStore((s) => s.selectionSpawnTarget);
  const openFloat = useFloatingSessionsStore((s) => s.open);
  const setPoppedOut = useFloatingSessionsStore((s) => s.setPoppedOut);
  const sessions = useSessionStore((s) => s.sessions);

  const [busy, setBusy] = useState<SelectionSpawnMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Free-form instruction for the `custom` mode — combined with the selection.
  const [customPrompt, setCustomPrompt] = useState('');
  // When an Explain mode is clicked with a file open and the preference is
  // "ask", we pause to confirm attaching the file path. Holds the pending mode.
  const [pendingExplain, setPendingExplain] = useState<SelectionSpawnMode | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // Above or below is decided once: opening More or a model list grows the popup, it doesn't send it to the other side.
  const sideRef = useRef<PopupSide | null>(null);

  // Which agent the origin runs — drives the quick-settings row (Claude gets
  // Model + Effort, Codex gets Model only, OpenCode and Antigravity a line
  // saying what opens) and AutocompleteTextarea's `/`
  // vs `$` behavior. Same precedence as the server's resolveOriginCli.
  const origin = sessions.get(originSessionId);
  const cli = (origin && detectAgentKind(origin)) ?? 'claude';
  const t = useT();

  const claudeModels = useClaudeModels(cli === 'claude');
  const [codexModels, setCodexModels] = useState<CodexModelOption[]>([]);
  const [codexModelStatus, setCodexModelStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');

  // Fetch the live Codex model catalog once per popup, only for Codex origins
  // (mirrors NewSessionModal's fetch — same endpoint, same shape).
  useEffect(() => {
    if (cli !== 'codex') return;
    const controller = new AbortController();
    setCodexModelStatus('loading');
    void fetch('/api/codex/models', { signal: controller.signal, cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Codex model catalog returned ${res.status}`);
        return res.json() as Promise<ListCodexModelsResponse>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(data.models)) throw new Error('No model list');
        setCodexModels(data.models);
        setCodexModelStatus('ready');
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setCodexModels([]);
        setCodexModelStatus('error');
      });
    return () => controller.abort();
  }, [cli]);

  const codexModelOptions = useMemo(() => {
    return [
      {
        value: '',
        label: t('popup.model.same'),
      },
      ...codexModels.map((item) => ({ value: item.id, label: item.displayName })),
    ];
  }, [codexModels, t]);

  // Under the selection, above it when only there is room, and always inside the window. Measured, not guessed: the
  // question grows as it is typed and two parts open in place.
  const { anchor } = selection;
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const place = (): void => {
      const at = placeSelectionPopup(
        { left: anchor.x, top: anchor.y, bottom: anchor.bottom },
        { width: el.offsetWidth, height: el.scrollHeight + el.offsetHeight - el.clientHeight },
        { width: window.innerWidth, height: window.innerHeight },
        sideRef.current,
      );
      sideRef.current = at.side;
      el.style.left = `${at.left}px`;
      el.style.top = `${at.top}px`;
    };
    sideRef.current = null;
    place();
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    resized?.observe(el);
    window.addEventListener('resize', place);
    return () => {
      resized?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [anchor]);

  const spawn = useCallback(async (mode: SelectionSpawnMode, opts?: { attachFile?: boolean }) => {
    if (busy) return;
    // The custom mode requires the user's own instruction.
    const trimmedCustom = customPrompt.trim();
    if (mode === 'custom' && !trimmedCustom) return;
    const request = buildFloatingSpawnRequest({
      originSessionId,
      cli,
      mode,
      source: {
        kind: currentFilePath ? 'file' : 'terminal',
        ...(spawnTerminalId ? { spawnTerminalId } : {}),
        ...(currentFilePath ? { filePath: currentFilePath } : {}),
      },
      selection: { text: selection.selection, contextLine: selection.contextLine },
      customPrompt: trimmedCustom,
      attachFilePath: opts?.attachFile,
      settings: { language, inheritContext, model: spawnModel, codexModel: spawnCodexModel, effort: spawnEffort },
    });

    // Open the eventual popup window's tab RIGHT NOW, synchronously, while
    // this click's transient activation is still fresh — see
    // preopenTerminalPopup's docblock. `spawn` is only ever called directly
    // from a real click (or the Attach-file confirm's Yes/No, itself a real
    // click), so this line still runs inside that same synchronous dispatch
    // even though `spawn` is async — everything below this point is async
    // (the fetch below), and window.open() called AFTER an await reliably
    // gets popup-blocked by Chrome, since forking a session is a real network
    // round trip, not instant. Skipped when the user has chosen to always
    // dock — nothing to preopen a window for.
    const preopened = spawnTarget === 'docked' ? null : preopenTerminalPopup();

    setBusy(mode);
    setError(null);
    try {
      const data = await requestFloatingSpawn(request);
      // The file is recorded even when it wasn't attached, so a starred selection can be highlighted back in it.
      await logFloatingSpawn(request, data, origin, currentFilePath ?? '');
      // Land the new session directly in a real OS window (the default), so it
      // can be dragged to another monitor without first docking it in-app and
      // then clicking detach. `openFloatWindow` owns the Electron / stale-preload
      // / browser branching.
      //
      // A `docked` outcome MUST still open the in-app panel: the session already
      // exists server-side and holds a WS subscription, so dropping it here would
      // leave a live forked CLI session with no UI attached — invisible and
      // unclosable. `setPoppedOut` is what makes the popout the sole subscriber,
      // and has to be set even though no panel ever mounted in the window case.
      const openDocked = (): void => {
        openFloat({ terminalId: data.terminalId, label: data.label, originSessionId });
      };
      if (spawnTarget === 'docked') {
        openDocked();
      } else {
        const outcome = await openFloatWindow({
          terminalId: data.terminalId,
          originSessionId,
          label: data.label,
          preopened,
        });
        if (outcome.placed === 'window') {
          setPoppedOut(data.terminalId, true);
        } else {
          openDocked();
          if (outcome.reason === 'stale-preload') {
            showToast(t('popup.dockedRestart'), 'info', 4000);
          } else if (outcome.reason === 'popup-blocked') {
            showToast(t('popup.dockedBlocked'), 'info', 5000);
          }
        }
      }
      onClose();
    } catch (err: unknown) {
      // The spawn API call failed (or threw before openFloatWindow ever got to
      // consume/close it) — the placeholder window must still be closed here,
      // or a failed spawn leaves a stray "Starting session…" tab open forever.
      preopened?.close();
      const msg = plainError(err instanceof Error ? err.message : String(err));
      setError(msg || t('popup.failed'));
    } finally {
      setBusy(null);
    }
  }, [busy, customPrompt, originSessionId, spawnTerminalId, selection, currentFilePath, language, inheritContext, origin, cli, spawnModel, spawnCodexModel, spawnEffort, spawnTarget, openFloat, setPoppedOut, onClose, t]);

  // Explain: with a file open and the preference "ask", pause to confirm
  // attaching the file path; otherwise honor the remembered choice. In the
  // terminal (no current file) it always spawns immediately.
  const onExplainClick = useCallback(() => {
    const mode: SelectionSpawnMode = 'explain-native';
    if (!currentFilePath) { void spawn(mode); return; }
    // Read the preference lazily — it only matters at click time, so subscribing
    // would re-render every mounted popup whenever the preference changes.
    const pref = useSettingsStore.getState().explainAttachFilePath;
    if (pref === 'always') { void spawn(mode, { attachFile: true }); return; }
    if (pref === 'never') { void spawn(mode, { attachFile: false }); return; }
    setPendingExplain(mode);
  }, [currentFilePath, spawn]);

  // Resolve the inline "Attach file path?" confirm: remember the choice and spawn.
  const resolveExplain = useCallback((attach: boolean) => {
    if (!pendingExplain) return;
    const mode = pendingExplain;
    setPendingExplain(null);
    useSettingsStore.getState().setExplainAttachFilePath(attach ? 'always' : 'never');
    void spawn(mode, { attachFile: attach });
  }, [pendingExplain, spawn]);

  // Auto-dismiss errors: long enough to read a sentence.
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(timer);
  }, [error]);

  if (typeof document === 'undefined') return null;

  // Every action freezes while a spawn is in flight or the file-path confirm is open.
  const frozen = busy !== null || pendingExplain !== null;
  const answerIn = language.selected;

  const action = (mode: SelectionSpawnMode, label: string, hint: string, icon: ReactNode, onClick: () => void) => (
    <Tooltip label={label} description={hint} placement="bottom">
      <button
        type="button"
        className={styles.action}
        disabled={frozen}
        aria-busy={busy === mode || undefined}
        onClick={onClick}
      >
        {icon}
        <span className={styles.actionLabel}>{busy === mode ? t('popup.starting') : label}</span>
      </button>
    </Tooltip>
  );

  const codexModelName = codexModels.find((m) => m.id === spawnCodexModel)?.displayName ?? spawnCodexModel;
  const modelWords = cli === 'codex'
    ? codexModelName || t('popup.model.same')
    : [spawnModel ? formatModelLabel(spawnModel) : t('popup.model.same'), spawnEffort].filter(Boolean).join(' · ');

  return createPortal(
    <div
      ref={rootRef}
      className={styles.popup}
      data-selection-popup="true"
      role="dialog"
      aria-label={t('popup.label')}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Mirror the captured selection. Focusing the question below collapses the browser's own highlight, so this is
          what tells the user the selected text is still attached. */}
      <div className={styles.preview} data-testid="selection-preview" title={selection.selection} aria-label={t('popup.selected')}>
        <bdi className={styles.previewText}>{selection.selection}</bdi>
      </div>

      <div className={styles.actions}>
        {action('explain-native', t('popup.explain'), t('popup.explain.hint', { language: answerIn }), <ExplainIcon />, onExplainClick)}
        {action('translate-selection-native', t('popup.translate'), t('popup.translate.hint', { language: answerIn }), <TranslateIcon />, () => void spawn('translate-selection-native'))}
        {action('vocab-native', t('popup.define'), t('popup.define.hint', { language: answerIn }), <DefineIcon />, () => void spawn('vocab-native'))}
      </div>

      {pendingExplain ? (
        <div className={styles.attach} data-testid="attach-file-confirm" role="group" aria-label={t('popup.attach')}>
          <span className={styles.attachText}>{t('popup.attach')}</span>
          <span className={styles.attachPath} title={currentFilePath}>{currentFilePath}</span>
          <div className={styles.attachButtons}>
            <button type="button" className={styles.quiet} disabled={busy !== null} onClick={() => resolveExplain(false)}>{t('popup.attach.no')}</button>
            <button type="button" className={styles.primary} disabled={busy !== null} onClick={() => resolveExplain(true)}>{t('popup.attach.yes')}</button>
          </div>
        </div>
      ) : (
        <div className={styles.ask}>
          <AutocompleteTextarea
            className={styles.question}
            value={customPrompt}
            onChange={setCustomPrompt}
            onKeyDown={(e) => {
              // Enter runs; Shift+Enter inserts a newline; ⌘/Ctrl+Enter also runs. An input method's own Enter (Pinyin,
              // Kana, Hangul) only accepts the word. (AutocompleteTextarea intercepts ArrowUp/Down/Enter/Escape itself
              // while its own dropdown is open, so this only fires otherwise.)
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void spawn('custom');
              }
            }}
            placeholder={t('popup.ask.placeholder')}
            rows={1}
            sessionId={originSessionId}
            projectPath={origin?.projectPath}
            ariaLabel={t('popup.ask.label')}
            disabled={busy !== null}
          />
          <Tooltip label={t('popup.ask.label')} description={t('popup.ask.hint')} placement="bottom">
            <button
              type="button"
              className={styles.primary}
              disabled={busy !== null || !customPrompt.trim()}
              aria-busy={busy === 'custom' || undefined}
              onClick={() => void spawn('custom')}
            >
              {busy === 'custom' ? t('popup.starting') : t('popup.ask')}
            </button>
          </Tooltip>
        </div>
      )}

      <div className={styles.options}>
        <AnswerLanguagePicker disabled={frozen} />
        {/* For whatever starts next. Blank inherits the origin session's own model and effort. */}
        {popupStartsFresh(cli) ? (
          <p className={styles.note}>{t('popup.startsFresh', { agent: agentKindInfo(cli).label })}</p>
        ) : (
          <>
            <button
              type="button"
              className={styles.model}
              aria-expanded={modelOpen}
              title={t('popup.model.change')}
              onClick={() => setModelOpen((v) => !v)}
            >
              <span className={styles.modelLabel}>{t('popup.model')}</span>
              <span className={styles.modelName}>{modelWords}</span>
              <span className={styles.caret} data-open={modelOpen || undefined} aria-hidden="true">▾</span>
            </button>
            {modelOpen && (
              <div className={styles.modelRow}>
                {cli === 'codex' ? (
                  codexModelStatus === 'ready' ? (
                    <Select
                      value={spawnCodexModel}
                      onChange={(v) => useSettingsStore.getState().setSelectionSpawnCodexModel(v)}
                      options={codexModelOptions}
                      placeholder={t('popup.model.same')}
                      className={styles.modelField}
                      title={t('popup.model')}
                    />
                  ) : (
                    <p className={styles.note}>{t(codexModelStatus === 'error' ? 'popup.model.unavailable' : 'popup.model.loading')}</p>
                  )
                ) : (
                  <>
                    <Combobox
                      value={spawnModel}
                      onChange={(v) => useSettingsStore.getState().setSelectionSpawnModel(v)}
                      items={[...claudeModels.options]}
                      placeholder={t('popup.model')}
                      className={styles.modelField}
                    />
                    <Combobox
                      value={spawnEffort}
                      onChange={(v) => useSettingsStore.getState().setSelectionSpawnEffort(v)}
                      items={[...EFFORT_LEVELS]}
                      placeholder={t('popup.effort')}
                      className={styles.effortField}
                    />
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>,
    document.body,
  );
}
