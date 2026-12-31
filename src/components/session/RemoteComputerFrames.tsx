/**
 * RemoteComputerFrames — other computers' shared sessions in the session strip (Nov 29 2026).
 *
 * One section per computer after a divider below this computer's own frames: its name, how many it shares and how
 * many need you, what its owner lets people here do, and an open button. An offline computer is a greyed header with
 * no rows. Inside, its sessions are drawn as this computer's own list is (RemoteSessionList, Dec 25 2026). They never
 * join this computer's rooms. Sections come from `buildRemoteFrames` (src/lib/remoteStrip.ts).
 *
 * What a card may do is read from that computer's Peer Control (plan Part B, Dec 19 2026, `useComputerControl`). Kill
 * asks first here, naming the computer (RemoteKillModal).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useComputerControl } from '@/hooks/useComputerControl';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { useUiStore } from '@/stores/uiStore';
import type { ComputerLevel } from '@/lib/computersApi';
import RemoteStartSession from './RemoteStartSession';
import RemoteSessionList from './RemoteSessionList';
import RemoteKillModal from './RemoteKillModal';
import { openRemoteSession } from './openRemoteSession';
import IconButton from '@/components/ui/IconButton';
import DetachIcon from '@/components/ui/DetachIcon';
import { frameSummary, type RemoteFrame } from '@/lib/remoteStrip';
import { FrameCollapseIcon } from './SessionFrameIcons';
import dp from '@/styles/modules/DetailPanel.module.css';
import styles from '@/styles/modules/RemoteComputerFrames.module.css';

interface Props {
  frames: readonly RemoteFrame[];
  /** The clock marks and recency are read against; the component's own 30 s clock when absent. */
  now?: number;
  /** The strip is the left rail (a column): the divider lies flat and cards span the rail. */
  vertical?: boolean;
  /** Draw the "Other computers" divider: only when this computer's own frames come before. Without it, the one
   *  computer shown is the whole list, so it gets its own PINNED and ACTIVE NOW. */
  divider?: boolean;
  /** A search is typed: folded frames open. */
  searching?: boolean;
}

const CLOCK_TICK_MS = 30_000;

function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export default function RemoteComputerFrames({ frames, vertical = false, divider = true, searching = false, now: fixedNow }: Props) {
  const clock = useClock();
  const now = fixedNow ?? clock;
  useComputerControl(frames.filter((f) => f.online).map((f) => f.id));

  return (
    <>
      {/* Also for a card in this list's own PINNED or ACTIVE NOW. */}
      <RemoteKillModal />
      {divider && frames.length > 0 && <div className={`${styles.divider}${vertical ? ` ${styles.dividerVertical}` : ''}`} role="separator" aria-label="Other computers">
        <span className={styles.dividerLabel} aria-hidden="true">Other computers</span>
      </div>}
      {frames.map((frame) => (
        <ComputerFrame key={frame.id} frame={frame} now={now} vertical={vertical} alone={!divider} searching={searching} />
      ))}
    </>
  );
}

/** The frame header's last words: what a person here may do there. */
const ALLOWS: Record<ComputerLevel, string> = {
  off: 'Watch only', read: 'Watch only', ask: 'Allows prompts', act: 'Allows changes', manage: 'Allows ending', full: 'Full control',
};

function ComputerFrame({ frame, now, vertical, alone, searching }: {
  frame: RemoteFrame;
  now: number;
  vertical: boolean;
  alone: boolean;
  searching: boolean;
}) {
  const foldKey = `remote:${frame.id}`;
  const folded = useUiStore((s) => s.frameGroupFolds.has(foldKey));
  const toggleFold = useUiStore((s) => s.toggleFrameGroupFold);
  // A search opens every frame, as in this computer's list.
  const collapsed = !frame.online || (folded && !searching);
  const control = useComputerControlStore((s) => s.byComputer[frame.id]);
  const summary = frameSummary(frame, control?.full);
  const plainHttp = useComputerControlStore((s) => s.errors[frame.id]?.code === 'insecure');
  const toggleName = collapsed ? `Expand ${frame.name}` : `Collapse ${frame.name}`;
  const needsYou = (frame.needsYou ?? 0) > 0;
  const name = <span className={`${dp.sessionTabRoomGroupLabel} ${styles.name}`}>{frame.name}</span>;
  let allows: ReactNode = null;
  if (frame.online && control) {
    allows = <span className={styles.allows} title={`What ${frame.name} lets you do here`}>{ALLOWS[control.full ? 'full' : control.level]}</span>;
  } else if (frame.online && plainHttp) {
    allows = <span className={styles.allows} title="Pin, proceed and kill go only over Tailscale or HTTPS">Watch only: needs Tailscale or HTTPS</span>;
  }
  return (
    <div
      className={`${dp.sessionTabRoomGroup} ${styles.frame}${frame.online ? '' : ` ${styles.offline}`}${collapsed ? ` ${dp.sessionTabRoomGroupCollapsed}` : ''}`}
      title={frame.online ? `${frame.name}: its ${control?.full ? '' : 'shared '}sessions` : `${frame.name}: ${frame.message ?? 'offline'}`}
      data-testid={`remote-frame-${frame.id}`}
    >
      {!vertical && name}
      <div className={dp.roomHeaderRow}>
        {frame.online && !searching && (
          <button
            type="button"
            className={dp.roomCollapseToggle}
            onClick={(e) => { e.stopPropagation(); toggleFold(foldKey); }}
            title={toggleName}
            aria-label={toggleName}
            aria-expanded={!collapsed}
          >
            <FrameCollapseIcon collapsed={collapsed} />
          </button>
        )}
        {vertical && name}
        <span className={`${styles.summary}${needsYou ? ` ${styles.needsYou}` : ''}`}>{summary}</span>
        {!vertical && allows}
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
      {vertical && !collapsed && allows && <div className={styles.allowsLine}>{allows}</div>}
      {!collapsed && (
        <RemoteSessionList frame={frame} control={control} now={now} vertical={vertical} alone={alone} searching={searching} />
      )}
    </div>
  );
}
