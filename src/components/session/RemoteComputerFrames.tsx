/**
 * RemoteComputerFrames — other computers' shared sessions in the session strip (Nov 29 2026).
 *
 * One frame per computer after a divider below this computer's own frames: its name, how many it shares and how
 * many need you, and an open button. An offline computer is a greyed header with no rows. The cards are read-only
 * (status, agent, title, age): clicking one opens that computer's window at the session (`remotes.open(id,
 * sessionId)`; a window already open is only brought forward). These sessions never join this computer's PINNED,
 * RECENT or rooms. Frames come from `buildRemoteFrames` (src/lib/remoteStrip.ts).
 */
import { useCallback, useEffect, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import IconButton from '@/components/ui/IconButton';
import DetachIcon from '@/components/ui/DetachIcon';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import { isAgentKind } from '@/lib/agentKinds';
import { statusColor, statusLabel } from '@/lib/sessionStatusStyle';
import { frameAge, frameSummary, type RemoteFrame } from '@/lib/remoteStrip';
import { FrameCollapseIcon } from './SessionFrameIcons';
import type { RemoteSessionSummary } from '@/types/electron';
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

async function openRemote(id: string, name: string, sessionId?: string): Promise<void> {
  const api = window.electronAPI?.remotes;
  if (!api) return;
  try {
    const res = await api.open(id, sessionId);
    if (!res.ok) showToast(`Couldn't open ${name}: ${res.error}`, 'error', 5000);
  } catch (err) {
    showToast(`Couldn't open ${name}: ${err instanceof Error ? err.message : String(err)}`, 'error', 5000);
  }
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

  if (frames.length === 0) return null;
  return (
    <>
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
        />
      ))}
    </>
  );
}

function ComputerFrame({ frame, collapsed, onToggle, now, vertical }: {
  frame: RemoteFrame;
  collapsed: boolean;
  onToggle: (id: string) => void;
  now: number;
  vertical: boolean;
}) {
  const summary = frameSummary(frame);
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
        {frame.online && (
          <IconButton
            size="sm"
            label="Open"
            ariaLabel={`Open ${frame.name}`}
            description="Open this computer's dashboard in its own window"
            onClick={() => void openRemote(frame.id, frame.name)}
          >
            <DetachIcon size={12} />
          </IconButton>
        )}
      </div>
      {!collapsed && frame.sessions.map((s) => (
        <RemoteSessionCard key={s.id} session={s} computerId={frame.id} computerName={frame.name} now={now} vertical={vertical} />
      ))}
    </div>
  );
}

function RemoteSessionCard({ session, computerId, computerName, now, vertical }: {
  session: RemoteSessionSummary;
  computerId: string;
  computerName: string;
  now: number;
  vertical: boolean;
}) {
  const mark = launcherForKind(session.agent && isAgentKind(session.agent) ? session.agent : null);
  const age = session.lastActivityAt === null ? null : frameAge(now - session.lastActivityAt);
  const status = statusLabel(session.status);
  return (
    <button
      type="button"
      className={`${styles.card}${vertical ? ` ${styles.cardRow}` : ''}`}
      onClick={() => void openRemote(computerId, computerName, session.id)}
      aria-label={`${session.title}, ${status}, on ${computerName}. Opens its window`}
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
  );
}
