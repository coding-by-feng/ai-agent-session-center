/**
 * RemoteComputerFrames — other computers' shared sessions in the session strip (Nov 29 2026).
 *
 * One frame per computer after a divider below this computer's own frames: its name, how many it shares and how
 * many need you, and an open button. An offline computer is a greyed header with no rows. The cards are read-only
 * (status, agent, title, age): clicking one opens that computer's window at the session (`remotes.open(id,
 * sessionId)`; a window already open is only brought forward). These sessions never join this computer's PINNED,
 * RECENT or rooms. Frames come from `buildRemoteFrames` (src/lib/remoteStrip.ts).
 *
 * Plan Part B (Dec 19 2026): where that computer's owner lets people here act, a card carries Proceed, pin and kill
 * (RemoteCardActions), read from that computer's Peer Control (`useComputerControl`); the frame header says what it
 * allows. Kill asks first here, naming the computer.
 */
import { useCallback, useEffect, useState } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { useComputerControl } from '@/hooks/useComputerControl';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { useUiStore } from '@/stores/uiStore';
import type { ComputerLevel } from '@/lib/computersApi';
import RemoteCardActions, { type KillTarget } from './RemoteCardActions';
import RemoteStartSession from './RemoteStartSession';
import { runRemoteAct } from './runRemoteAct';
import { openRemoteSession } from './openRemoteSession';
import { showRemoteSession } from './showRemoteSession';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import IconButton from '@/components/ui/IconButton';
import DetachIcon from '@/components/ui/DetachIcon';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import { isAgentKind } from '@/lib/agentKinds';
import { statusColor, statusLabel } from '@/lib/sessionStatusStyle';
import { frameAge, frameSummary, type RemoteFrame } from '@/lib/remoteStrip';
import { FrameCollapseIcon } from './SessionFrameIcons';
import type { RemoteSessionSummary } from '@/types/electron';
import type { ComputerSessionRow } from '@/lib/computersApi';
import dp from '@/styles/modules/DetailPanel.module.css';
import styles from '@/styles/modules/RemoteComputerFrames.module.css';

interface Props {
  frames: readonly RemoteFrame[];
  /** The clock the ages are read against; the component's own 30 s clock when absent. */
  now?: number;
  /** The strip is the left rail (a column): the divider lies flat and cards span the rail. */
  vertical?: boolean;
  /** Draw the "Other computers" divider: only when this computer's own frames come before. */
  divider?: boolean;
}

const AGE_TICK_MS = 30_000;

function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export default function RemoteComputerFrames({ frames, vertical = false, divider = true, now: fixedNow }: Props) {
  const clock = useClock();
  const now = fixedNow ?? clock;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const [killing, setKilling] = useState<KillTarget | null>(null);
  const openModal = useUiStore((s) => s.openModal);
  const closeModal = useUiStore((s) => s.closeModal);
  const askKill = useCallback((target: KillTarget) => {
    setKilling(target);
    openModal(REMOTE_KILL_MODAL);
  }, [openModal]);
  useComputerControl(frames.filter((f) => f.online).map((f) => f.id));

  if (frames.length === 0) return null;
  return (
    <>
      {killing && (
        <Modal modalId={REMOTE_KILL_MODAL} title={`Kill ${killing.title} on ${killing.computerName}?`} onClose={() => setKilling(null)}>
          <p className={styles.confirmText}>Its terminal on {killing.computerName} is closed and the session ends there.</p>
          <span className={styles.confirmRow}>
            <Button size="sm" variant="quiet" onClick={() => { closeModal(); setKilling(null); }}>Cancel</Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                const target = killing;
                closeModal();
                setKilling(null);
                void runRemoteAct(target.computerId, target.sessionId, 'kill');
              }}
            >
              Kill
            </Button>
          </span>
        </Modal>
      )}
      {divider && <div className={`${styles.divider}${vertical ? ` ${styles.dividerVertical}` : ''}`} role="separator" aria-label="Other computers">
        <span className={styles.dividerLabel} aria-hidden="true">Other computers</span>
      </div>}
      {frames.map((frame) => (
        <ComputerFrame
          key={frame.id}
          frame={frame}
          collapsed={!frame.online || collapsed.has(frame.id)}
          onToggle={toggle}
          now={now}
          vertical={vertical}
          onKill={askKill}
        />
      ))}
    </>
  );
}

const REMOTE_KILL_MODAL = 'remote-session-kill';

/** The frame header's last words: what a person here may do there. */
const ALLOWS: Record<ComputerLevel, string> = {
  off: 'Watch only', read: 'Watch only', ask: 'Allows prompts', act: 'Allows changes', manage: 'Allows ending',
};

function ComputerFrame({ frame, collapsed, onToggle, now, vertical, onKill }: {
  frame: RemoteFrame;
  collapsed: boolean;
  onToggle: (id: string) => void;
  now: number;
  vertical: boolean;
  onKill: (target: KillTarget) => void;
}) {
  const summary = frameSummary(frame);
  const control = useComputerControlStore((s) => s.byComputer[frame.id]);
  const plainHttp = useComputerControlStore((s) => s.errors[frame.id]?.code === 'insecure');
  const toggleName = collapsed ? `Expand ${frame.name}` : `Collapse ${frame.name}`;
  const needsYou = (frame.needsYou ?? 0) > 0;
  return (
    <div
      className={`${dp.sessionTabRoomGroup} ${styles.frame}${frame.online ? '' : ` ${styles.offline}`}${collapsed ? ` ${dp.sessionTabRoomGroupCollapsed}` : ''}`}
      title={frame.online ? `${frame.name}: its shared sessions` : `${frame.name}: ${frame.message ?? 'offline'}`}
      data-testid={`remote-frame-${frame.id}`}
    >
      <span className={dp.sessionTabRoomGroupLabel}>{frame.name}</span>
      <div className={dp.roomHeaderRow}>
        {frame.online && (
          <button
            type="button"
            className={dp.roomCollapseToggle}
            onClick={(e) => { e.stopPropagation(); onToggle(frame.id); }}
            title={toggleName}
            aria-label={toggleName}
            aria-expanded={!collapsed}
          >
            <FrameCollapseIcon collapsed={collapsed} />
          </button>
        )}
        <span className={`${styles.summary}${needsYou ? ` ${styles.needsYou}` : ''}`}>{summary}</span>
        {frame.online && control && (
          <span className={styles.allows} title={`What ${frame.name} lets you do here`}>{ALLOWS[control.level]}</span>
        )}
        {frame.online && !control && plainHttp && (
          <span className={styles.allows} title="Pin, proceed and kill go only over Tailscale or HTTPS">Watch only: needs Tailscale or HTTPS</span>
        )}
        {frame.online && control?.start && (
          <RemoteStartSession computerId={frame.id} computerName={frame.name} start={control.start} />
        )}
        {frame.online && (
          <IconButton
            size="sm"
            label="Open"
            ariaLabel={`Open ${frame.name}`}
            description="Open this computer's dashboard in its own window"
            onClick={() => void openRemoteSession(frame.id, frame.name)}
          >
            <DetachIcon size={12} />
          </IconButton>
        )}
      </div>
      {!collapsed && frame.sessions.map((s) => (
        <RemoteSessionCard
          key={s.id}
          session={s}
          computerId={frame.id}
          computerName={frame.name}
          now={now}
          vertical={vertical}
          level={control?.level ?? null}
          row={control?.rows[s.id] ?? null}
          onKill={onKill}
        />
      ))}
    </div>
  );
}

function RemoteSessionCard({ session, computerId, computerName, now, vertical, level, row, onKill }: {
  session: RemoteSessionSummary;
  computerId: string;
  computerName: string;
  now: number;
  vertical: boolean;
  level: ComputerLevel | null;
  row: ComputerSessionRow | null;
  onKill: (target: KillTarget) => void;
}) {
  const mark = launcherForKind(session.agent && isAgentKind(session.agent) ? session.agent : null);
  const age = session.lastActivityAt === null ? null : frameAge(now - session.lastActivityAt);
  const status = statusLabel(session.status);
  const shown = useRemoteViewStore((s) => s.shown?.computerId === computerId && s.shown.sessionId === session.id);
  return (
    <span className={`${styles.cardWrap}${vertical ? ` ${styles.cardWrapRow}` : ''}`}>
    <button
      type="button"
      className={`${styles.card}${vertical ? ` ${styles.cardRow}` : ''}`}
      // In this window's panel (Dec 3 2026); the frame's ⧉ still opens the whole dashboard in its own window.
      onClick={() => showRemoteSession(computerId, computerName, session.id)}
      aria-current={shown ? 'true' : undefined}
      aria-label={`${session.title}, ${status}, on ${computerName}`}
      title={`${session.title} · ${status} · on ${computerName}`}
      data-testid={`remote-card-${session.id}`}
    >
      <span className={styles.cardTop}>
        <span className={styles.dot} style={{ background: statusColor(session.status) }} aria-hidden="true" />
        {mark && <span className={styles.mark} aria-hidden="true"><mark.Icon size={11} /></span>}
        <span className={styles.title}>{session.title}</span>
      </span>
      {age && <span className={styles.age} aria-hidden="true">{age}</span>}
    </button>
    {level && row && (
      <RemoteCardActions computerId={computerId} computerName={computerName} title={session.title} row={row} level={level} onKill={onKill} />
    )}
    </span>
  );
}
