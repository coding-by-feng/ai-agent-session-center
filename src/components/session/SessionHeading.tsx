/**
 * SessionHeading — the open session's name, remark, status and controls: the panel's top row, stacked in the left rail.
 */
import HostedConnectionMenu from '@/components/hosted/HostedConnectionMenu';
import { useCallback, useState, useRef, useEffect } from 'react';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useLabelStore } from '@/stores/labelStore';
import { LabelChip } from './LabelPicker';
import CentralBadge from './CentralBadge';
import HandsOffToggle from './HandsOffToggle';
import PlanUsageChip from './PlanUsageChip';
import DiskChip from './DiskChip';
import { IS_LITE } from '@/lib/edition';
import SessionRuntimeChip from './SessionRuntimeChip';
import { resolveRuntimeDisplay } from '@/lib/sessionRuntime';
import AgendaPanelButton from './AgendaPanelButton';
import IconButton from '@/components/ui/IconButton';
import { CollapseRailIcon, EditIcon, MinimizeIcon, PinIcon, SkullIcon } from '@/components/ui/icons';
import { KILL_MODAL_ID } from './KillConfirmModal';
import { useShortcutStore } from '@/stores/shortcutStore';
import { keyComboToString } from '@/lib/shortcutKeys';
import chipStyles from '@/styles/modules/Chip.module.css';
import Tooltip from '@/components/ui/Tooltip';
import ProjectPathLine from './ProjectPathLine';
import SessionPromptPeek from './SessionPromptPeek';
import { PEEK_HOVER_DELAY_MS } from '@/lib/promptPeek';
import { tooltips } from '@/lib/tooltips';
import { ASLEEP, statusOrCompacting } from '@/lib/sessionStatusStyle';
import StatusBadge from './StatusBadge';
import { isPopoutWindow } from '@/lib/windowRole';
import styles from '@/styles/modules/DetailPanel.module.css';

interface Props {
  session: Session;
  /** Its number in the list, 0 when it isn't listed. */
  index: number;
  /** In the left rail (stacked), not the top bar. */
  isVertical: boolean;
  statusLabel?: string;
  duration?: string;
  isDisconnected?: boolean;
  onClose?: () => void;
  controls?: React.ReactNode;
  model?: string;
  /** The list's own buttons, which the top bar shows in this row. */
  listActions: React.ReactNode;
}

export default function SessionHeading({
  session: currentSession, index: currentIndex, isVertical,
  statusLabel, duration, isDisconnected,
  onClose, controls, model, listActions,
}: Props) {
  const toggleNavRailCollapsed = useUiStore((s) => s.toggleNavRailCollapsed);
  const primaryName = currentSession.title || currentSession.projectName || '(untitled)';
  const secondaryName = currentSession.title && currentSession.projectName && currentSession.title !== currentSession.projectName
    ? currentSession.projectName
    : null;
  const hasRuntimeChip = resolveRuntimeDisplay(currentSession) !== null;

  // How to get back here from the keyboard: the user's own binding for "Switch to
  // session N" (1–9), else "Go to session by number". A string, so the selector is stable.
  const jumpHint = useShortcutStore((st) => {
    const id = currentIndex >= 1 && currentIndex <= 9 ? `switchSession${currentIndex}` : 'jumpToSession';
    const combo = st.bindings.find((b) => b.actionId === id)?.combo ?? null;
    if (!combo) return 'The number its card carries in the list';
    return currentIndex <= 9
      ? `${keyComboToString(combo)} switches here`
      : `${keyComboToString(combo)}, then ${currentIndex}, switches here`;
  });
  // ---- Inline rename for the header title (currentSession) ----
  const [headerEditing, setHeaderEditing] = useState(false);
  const [headerDraft, setHeaderDraft] = useState(primaryName);
  const headerInputRef = useRef<HTMLInputElement | null>(null);

  /** What the rename box was pre-filled with. An untitled session pre-fills
   *  its project name, and saving that untouched would be a manual rename —
   *  which permanently suppresses the automatic title from the first prompt.
   *  So only text the user actually changed is ever saved. */
  const headerEditFrom = useRef('');

  const beginHeaderEdit = useCallback(() => {
    const initial = currentSession.title || currentSession.projectName || '';
    headerEditFrom.current = initial.trim();
    setHeaderDraft(initial);
    setHeaderEditing(true);
  }, [currentSession.title, currentSession.projectName]);

  const commitHeaderEdit = useCallback(() => {
    const trimmed = headerDraft.trim();
    if (trimmed && trimmed !== headerEditFrom.current && trimmed !== currentSession.title) {
      useSessionStore.getState().setSessionTitle(currentSession.sessionId, trimmed);
    }
    setHeaderEditing(false);
  }, [headerDraft, currentSession.sessionId, currentSession.title]);

  const cancelHeaderEdit = useCallback(() => {
    setHeaderEditing(false);
  }, []);

  // ---- Progress remark (inline, under the title) ----
  const [remarkEditing, setRemarkEditing] = useState(false);
  const [remarkDraft, setRemarkDraft] = useState('');
  const remarkInputRef = useRef<HTMLInputElement | null>(null);
  const currentRemark = currentSession.remark ?? '';

  const beginRemarkEdit = useCallback(() => {
    setRemarkDraft(currentSession.remark ?? '');
    setRemarkEditing(true);
  }, [currentSession.remark]);

  const commitRemarkEdit = useCallback(() => {
    // No trimmed-truthy guard: clearing the remark is a legitimate edit.
    useSessionStore.getState().setSessionRemark(currentSession.sessionId, remarkDraft);
    setRemarkEditing(false);
  }, [remarkDraft, currentSession.sessionId]);

  const cancelRemarkEdit = useCallback(() => {
    setRemarkEditing(false);
  }, []);

  useEffect(() => {
    if (remarkEditing && remarkInputRef.current) {
      remarkInputRef.current.focus();
      remarkInputRef.current.select();
    }
  }, [remarkEditing]);

  useEffect(() => {
    if (headerEditing && headerInputRef.current) {
      headerInputRef.current.focus();
      headerInputRef.current.select();
    }
  }, [headerEditing]);

  // ---- Label picker (client-only session labels) ----
  const currentLabel = useLabelStore((s) => s.labels[currentSession.sessionId]);
  const labelColor = useLabelStore((s) => s.labelColor);
  // A switch to another session abandons the open title and remark editors
  // (session A's draft would otherwise commit onto session B). Adjusted while rendering, from the session last rendered: an
  // effect per field did the same one render late.
  const [shownSessionId, setShownSessionId] = useState(currentSession.sessionId);
  if (shownSessionId !== currentSession.sessionId) {
    setShownSessionId(currentSession.sessionId);
    setRemarkEditing(false);
    setHeaderEditing(false);
  }

  // Fold the left rail to a thin strip (left dock only).
  const collapseRail = isVertical ? (
    <span className={styles.switcherCollapseBtn}>
      <IconButton size="sm" label="Collapse session panel" onClick={toggleNavRailCollapsed}>
        <CollapseRailIcon />
      </IconButton>
    </span>
  ) : null;
  // Only where useAgendaToggle answers the button: no AGENDA in Lite or in a pop-out window.
  const showAgendaButton = !IS_LITE && !isPopoutWindow();
  const minimizeButton = onClose ? (
    // switcherMinimizeBtn: the phone breakpoint pulls it to the FRONT of the
    // wrap order (it is how you get back to the session list). On the wrapper:
    // Tooltip wraps the button in a span, and that span is the flex item.
    <span className={styles.switcherMinimizeBtn}>
      <IconButton size="sm" label="Minimize" ariaLabel="Minimize session panel" onClick={onClose}>
        <MinimizeIcon />
      </IconButton>
    </span>
  ) : null;
  const sessionIcons = (
    <>
      <IconButton size="sm" label="Rename session" className={styles.switcherRenameBtn} onClick={beginHeaderEdit}>
        <EditIcon />
      </IconButton>
      {/* Pin (Dec 19 2026): the open session pins from its own header again, not only from its card in the list. */}
      <IconButton
        size="sm"
        label={currentSession.pinned ? 'Unpin session' : 'Pin session'}
        pressed={currentSession.pinned === true}
        className={styles.switcherRenameBtn}
        onClick={() => useSessionStore.getState().togglePin(currentSession.sessionId)}
      >
        <PinIcon filled={currentSession.pinned === true} />
      </IconButton>
      {currentSession.status !== 'ended' && (
        <IconButton
          size="sm"
          tone="danger"
          label={tooltips.ctrlKill.label}
          description={tooltips.ctrlKill.description}
          className={styles.switcherKillBtn}
          onClick={() => useUiStore.getState().openModal(KILL_MODAL_ID)}
        >
          <SkullIcon />
        </IconButton>
      )}
    </>
  );
  // The rail asks the kit for roomy touch icons (Button.module.css): 16px glyphs in the 44px target.
  return (
    <div className={styles.switcherToggle} data-touch-icons={isVertical ? 'roomy' : undefined}>
      <div className={styles.switcherNameDisplay}>
        {/* The rail stacks these groups on small screens. Wide panels align the
            readings with the project and the panel buttons with the title. */}
        {isVertical ? (
          <div className={styles.switcherUsageLine}>
            <PlanUsageChip session={currentSession} />
            {/* The disk this session works on (Nov 26 2026): room left, amber when low, red near full. */}
            {!IS_LITE && <DiskChip sessionId={currentSession.sessionId} compact />}
            <span className={styles.switcherPanelButtons}>
              {/* Agenda (Dec 5 2026): app-level, so it sits with the panel's own buttons, not the session's. */}
              {showAgendaButton && <AgendaPanelButton />}
              {collapseRail}
              {minimizeButton}
            </span>
          </div>
        ) : (
          <>
            <PlanUsageChip session={currentSession} />
            {!IS_LITE && <DiskChip sessionId={currentSession.sessionId} />}
          </>
        )}
        <div className={styles.switcherIdentity}>
          {/* The session's number — the badge its card carries, and what the switch
              shortcuts use. The status dot that sat beside it repeated the status
              badge below, so it is gone (AASC-11); the number now says what it is. */}
          {currentIndex > 0 && (
            <Tooltip label={`Session #${currentIndex}`} description={jumpHint} placement="bottom">
              <span className={styles.switcherIndex}>
                <span className={chipStyles.srOnly}>Session number </span>
                {currentIndex}
              </span>
            </Tooltip>
          )}
          {headerEditing ? (
            <input
              ref={headerInputRef}
              className={styles.switcherNameInput}
              value={headerDraft}
              onChange={(e) => setHeaderDraft(e.target.value)}
              onBlur={commitHeaderEdit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitHeaderEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelHeaderEdit();
                }
              }}
              aria-label="Session title"
              maxLength={200}
            />
          ) : (
            <>
              <span
                className={styles.switcherName}
                onDoubleClick={beginHeaderEdit}
              >
                {/* Hover peeks at the session (Oct 23 2026): where it runs, your remark and
                    the last prompts you typed, each in full (Oct 29), so the pointer may move
                    in to scroll a long one. Its first line is the full name, which the
                    native title used to give when the rail clamps a long one. */}
                <Tooltip
                  label={primaryName}
                  content={<SessionPromptPeek session={currentSession} />}
                  wide
                  interactive
                  delay={PEEK_HOVER_DELAY_MS}
                  placement={isVertical ? 'right' : 'bottom'}
                  triggerClassName={styles.switcherNameTrigger}
                >
                  <span className={styles.switcherNameText}>{primaryName}</span>
                </Tooltip>
                {/* Rename sits by the name it renames (Nov 18 2026), not in the actions row below. In the rail both
                    icons moved up to the usage line (Dec 17 2026), so the title has its row to itself. */}
                {!isVertical && sessionIcons}
              </span>
              {/* Dec 15 2026: the title's icon row (Pin, Automation, Label, Remark, Pop out, Kill) is gone; Kill
                  moved to each card in the list below. Only Hands off stays, and only on a session that is hands
                  off: it is the one control that turns the flag off. */}
              {currentSession.handsOff === true && (
                <span className={styles.switcherTitleActions}>
                  <HandsOffToggle key={currentSession.sessionId} session={currentSession} />
                </span>
              )}
            </>
          )}
          {currentLabel && (
            <LabelChip name={currentLabel} color={labelColor(currentLabel)} className={styles.switcherLabelChip} />
          )}
          {/* A central session (server/mcp): after the actions, never between them and the name. */}
          {currentSession.central && (
            <CentralBadge central={currentSession.central} className={styles.switcherCentral} />
          )}
        </div>
        {/* The project folder (Dec 3 2026): hover or focus shows its full path, a click shows it here. Keyed by
            session, so switching session shows the name again. */}
        {secondaryName && (currentSession.projectPath ? (
          <ProjectPathLine key={currentSession.sessionId} name={secondaryName} path={currentSession.projectPath} />
        ) : (
          <span className={styles.switcherProject}>{secondaryName}</span>
        ))}
      </div>

      {/* ── Progress remark — under the title, above the controls ──
          Rendered only when there is something to show: an existing remark, or
          an open editor (no empty placeholder row since the note icon went, Dec 15 2026), so the 38px bar never grows a second line for
          the sessions (most of them) that carry no remark. `flex-basis:100%`
          gives it its own line in the top bar; the rail stacks it naturally. */}
      {remarkEditing ? (
        <input
          ref={remarkInputRef}
          className={styles.switcherRemarkInput}
          value={remarkDraft}
          onChange={(e) => setRemarkDraft(e.target.value)}
          onBlur={commitRemarkEdit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitRemarkEdit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelRemarkEdit();
            }
          }}
          placeholder="What's happening in this session?"
          aria-label="Session remark"
          maxLength={200}
        />
      ) : currentRemark ? (
        <button
          type="button"
          className={styles.switcherRemark}
          onClick={beginRemarkEdit}
          title={currentRemark}
          aria-label={`Remark: ${currentRemark}. Click to edit.`}
        >
          {currentRemark}
        </button>
      ) : null}

      {/* Right side: status + duration + display toggle + minimize */}
      <div className={styles.switcherMeta}>
        <div className={styles.switcherState}>
          {/* The shared status mark — the same glyph and words as the LIVE card (AASC-11). */}
          {statusLabel && (
            <StatusBadge
              status={currentSession.asleepAt ? ASLEEP : isDisconnected ? 'ended' : statusOrCompacting(currentSession)}
              className={styles.switcherStatus}
            />
          )}
          {duration && (
            <span className={styles.detailDuration}>{duration}</span>
          )}
          {/* The rail's ✎ Rename, 📍 Pin and ☠ Kill (Dec 20 2026): on the status line, after "Working · 39s". A line of
              their own under the usage chips (Dec 19) cost a row; beside those chips (Dec 17–19) they squeezed the
              disk chip to "3…". The top bar keeps them beside the name. */}
          {isVertical && (
            <div className={styles.switcherSessionButtons} role="group" aria-label="Session actions">{sessionIcons}</div>
          )}
        </div>
        <div className={styles.switcherSettings}>
          {/* Claude: the model · effort it runs on NOW, following /model and /effort live.
              Others (Codex) report neither, so they keep the launch model as plain text. */}
          {hasRuntimeChip ? (
            <SessionRuntimeChip session={currentSession} />
          ) : model && (
            /* title: the badge is clamped to one ellipsised line (see
               .detailModel), so hover is the only way to read a long id. */
            <span className={styles.detailModel} title={model}>{model}</span>
          )}
          <HostedConnectionMenu />
          {controls && (
            <span className={styles.switcherControls}>{controls}</span>
          )}
        </div>
        {!isVertical && listActions}
        {!isVertical && minimizeButton}
      </div>
    </div>
  );
}
