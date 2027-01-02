import { IS_LITE_CLIENT } from '@/lib/liteClient';
/**
 * KillConfirmModal confirms killing a session process (SIGTERM -> SIGKILL).
 * Ported from the kill modal logic in public/js/sessionControls.js.
 *
 * Two ways in: the panel's skull (`KILL_MODAL_ID`, the selected session) and a
 * LIVE board card's (`SESSION_KILL_MODAL_ID`, the session in
 * `sessionKillTargetId`). It names the session by its title, since the board
 * shows several sessions of one project side by side.
 *
 * Killed from its panel, the panel steps back to the session opened before it
 * (`leaveSession`) rather than closing; from a board card, it closes the
 * (minimized) panel only if that was the panel's session.
 */
import { useRef, useState } from 'react';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore, SESSION_KILL_MODAL_ID } from '@/stores/uiStore';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { showToast } from '@/components/ui/ToastContainer';
import Button from '@/components/ui/Button';
import styles from '@/styles/modules/Modal.module.css';
import { requestSessionKill } from '@/lib/sessionActions';
import { archiveRoomOf, leaveRoomForArchive } from '@/lib/sessionArchive';
import { useRoomStore } from '@/stores/roomStore';
import { roomPathOf } from '@/lib/roomTree';

export const KILL_MODAL_ID = 'kill-confirm';

export default function KillConfirmModal() {
  const activeModal = useUiStore((s) => s.activeModal);
  const sessionKillTargetId = useUiStore((s) => s.sessionKillTargetId);
  const closeModal = useUiStore((s) => s.closeModal);
  const restoreDetailPanel = useUiStore((s) => s.restoreDetailPanel);
  const selectedSessionId = useSessionStore((s) => s.selectedSessionId);
  const sessions = useSessionStore((s) => s.sessions);
  const deselectSession = useSessionStore((s) => s.deselectSession);
  const leaveSession = useSessionStore((s) => s.leaveSession);
  const [killing, setKilling] = useState<null | 'kill' | 'archive'>(null);
  const rooms = useRoomStore((s) => s.rooms);

  const fromPanel = activeModal === KILL_MODAL_ID;
  const targetId =
    activeModal === SESSION_KILL_MODAL_ID ? sessionKillTargetId
      : fromPanel ? selectedSessionId
        : null;
  const box = useRef<HTMLDivElement>(null);
  useFocusTrap(box, targetId !== null);
  if (!targetId) return null;

  const session = sessions.get(targetId);
  const title = session ? sessionDisplayTitle(session) : targetId.slice(0, 8);
  const where = session?.projectName && session.projectName !== title ? ` in ${session.projectName}` : '';
  const roomLabel = roomPathOf(rooms, targetId)?.label ?? null;

  const handleCancel = () => {
    closeModal();
  };

  // Archive is the same kill, keeping the room on the history row (HISTORY → Archived resumes it there).
  const handleConfirm = async (mode: 'kill' | 'archive') => {
    if (killing) return;
    setKilling(mode);
    try {
      const room = mode === 'archive' ? archiveRoomOf(targetId) : null;
      const result = mode === 'archive'
        ? await requestSessionKill(targetId, session?.terminalId, { room })
        : await requestSessionKill(targetId, session?.terminalId);
      if (result.ok && mode === 'archive') leaveRoomForArchive(targetId, room);
      if (result.warning) showToast(result.warning, 'error');
      showToast(result.message, result.ok ? 'success' : 'error');
      // A board card can kill a session other than the panel's: leave that one
      // open. Read now, not from the render: the selection may have moved.
      if (result.ok && useSessionStore.getState().selectedSessionId === targetId) {
        if (fromPanel) {
          const nextId = leaveSession(targetId);
          const next = nextId ? useSessionStore.getState().sessions.get(nextId) : undefined;
          if (next) showToast(`Switched to ${sessionDisplayTitle(next)}`, 'info', 1500);
        } else {
          // The board is only reachable with the panel minimized: un-minimize
          // too, or its "Restore" chip stays up for a session that is gone.
          deselectSession();
          restoreDetailPanel();
        }
      }
    } finally {
      setKilling(null);
      closeModal();
    }
  };

  return (
    <div className={styles.overlay} onClick={handleCancel}>
      <div
        ref={box}
        tabIndex={-1}
        className={styles.panel}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="kill-confirm-title"
      >
        <h3 id="kill-confirm-title">Kill Session</h3>
        <p>
          Kill session &quot;{title}&quot;{where}? This will close its managed
          terminal or terminate its isolated agent process.
        </p>
        {!IS_LITE_CLIENT && <p>
          Archive ends it the same way, then keeps it in HISTORY → Archived
          {roomLabel ? <> with its room, <strong>{roomLabel}</strong>,</> : null} to resume later.
        </p>}
        <div className={styles.actions}>
          {/* The shared kit (AASC-11): one font and one height for all three, the danger
              look on the destructive one only, set apart by the divider (8px gap). */}
          <Button onClick={handleCancel}>CANCEL</Button>
          {!IS_LITE_CLIENT && <Button
            variant="primary"
            onClick={() => void handleConfirm('archive')}
            disabled={killing !== null}
            aria-busy={killing === 'archive' || undefined}
          >
            {killing === 'archive' ? 'ARCHIVING...' : 'ARCHIVE'}
          </Button>}
          <span className={styles.actionDivider} aria-hidden="true" />
          <Button
            variant="danger"
            onClick={() => void handleConfirm('kill')}
            disabled={killing !== null}
            aria-busy={killing === 'kill' || undefined}
          >
            {killing === 'kill' ? 'KILLING...' : 'KILL'}
          </Button>
        </div>
      </div>
    </div>
  );
}
