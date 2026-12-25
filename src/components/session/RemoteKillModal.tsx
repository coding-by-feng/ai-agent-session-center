/** RemoteKillModal — asks before ending a session on another computer, and names that computer (plan Part B, Dec 19 2026). */
import Button from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import { useRemoteRailStore } from '@/stores/remoteRailStore';
import { useUiStore } from '@/stores/uiStore';
import { REMOTE_KILL_MODAL } from './remoteCardHost';
import { runRemoteAct } from './runRemoteAct';
import styles from '@/styles/modules/RemoteComputerFrames.module.css';

export default function RemoteKillModal() {
  const target = useRemoteRailStore((s) => s.killing);
  const askKill = useRemoteRailStore((s) => s.askKill);
  const closeModal = useUiStore((s) => s.closeModal);
  if (!target) return null;
  const close = () => { closeModal(); askKill(null); };
  return (
    <Modal modalId={REMOTE_KILL_MODAL} title={`Kill ${target.title} on ${target.computerName}?`} onClose={() => askKill(null)}>
      <p className={styles.confirmText}>Its terminal on {target.computerName} is closed and the session ends there.</p>
      <span className={styles.confirmRow}>
        <Button size="sm" variant="quiet" onClick={close}>Cancel</Button>
        <Button
          size="sm"
          variant="danger"
          onClick={() => {
            close();
            void runRemoteAct(target.computerId, target.sessionId, 'kill');
          }}
        >
          Kill
        </Button>
      </span>
    </Modal>
  );
}
