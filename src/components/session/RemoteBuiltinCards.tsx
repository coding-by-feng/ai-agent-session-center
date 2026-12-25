/**
 * RemoteBuiltinCards — other computers' sessions inside this window's built-in frames (plan Part B, decision D2, Dec 19
 * 2026), each naming its computer. RemotePinnedCards: the ones pinned on their own computer, under Pinned here. Active
 * now draws its own with RemoteBuiltinCard (SessionSwitcher mixes them in). A click shows the session in this window's
 * panel, as its computer frame's card does. Since Dec 25 2026 each is the list's own card (SessionTabCard).
 *
 * Only while the strip shows every computer (its Computer filter is All); the cards come from the same reads as the
 * computer frames (computerControlStore), so nothing more is asked.
 */
import { useState } from 'react';
import type { Room } from '@/types';
import type { RemoteSessionSummary } from '@/types/electron';
import { remoteSession } from '@/lib/remoteSessions';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { useRemoteChecksStore } from '@/stores/remoteChecksStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { remoteCardHost } from './remoteCardHost';
import SessionTabCard from './SessionTabCard';
import { showRemoteSession } from './showRemoteSession';

export default function RemotePinnedCards({ isCompact = true }: { isCompact?: boolean }) {
  const byComputer = useComputerControlStore((s) => s.byComputer);
  const computers = useRemoteChecksStore((s) => s.computers);
  return Object.entries(byComputer).flatMap(([computerId, control]) =>
    Object.values(control.rows).filter((row) => row.pinned).map((row) => (
      <RemoteBuiltinCard
        key={`${computerId}:${row.id}`}
        kind="pinned"
        isCompact={isCompact}
        computerId={computerId}
        computerName={computers.find((c) => c.id === computerId)?.name ?? 'Another computer'}
        summary={{ id: row.id, title: row.title, status: row.status, agent: row.cli, lastActivityAt: row.lastActivityAt }}
      />
    )));
}

export function RemoteBuiltinCard({ kind, isCompact, computerId, computerName, summary }: {
  kind: 'pinned' | 'recent';
  isCompact: boolean;
  computerId: string;
  computerName: string;
  summary: RemoteSessionSummary;
}) {
  const control = useComputerControlStore((s) => s.byComputer[computerId]);
  const isCurrent = useRemoteViewStore((s) => s.shown?.computerId === computerId && s.shown.sessionId === summary.id);
  const [mountedAt] = useState(() => Date.now());
  const row = control?.rows[summary.id] ?? null;
  // Its rows are read but don't hold it: it has ended there.
  if (control && !row) return null;
  // Marks count from the last read, or "Compacting" would go stale on a card that stays up.
  const session = remoteSession(summary, row, control?.at ?? mountedAt);
  return (
    <SessionTabCard
      session={session}
      host={remoteCardHost({ computerId, computerName, session, row, level: control?.level ?? null, place: kind })}
      roomPath={{ room: { id: computerId, name: computerName } as Room, label: computerName }}
      isCurrent={isCurrent}
      isCopy
      canDrag={false}
      onSwitch={(id) => showRemoteSession(computerId, computerName, id)}
      isCompact={isCompact}
      index={0}
    />
  );
}
