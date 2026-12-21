/**
 * RemoteBuiltinCards — other computers' sessions inside this window's PINNED and RECENT frames (plan Part B, decision
 * D2, Dec 19 2026): a session pinned on its own computer shows under Pinned here, and one opened here lately under
 * Recent, each naming its computer. A click shows it in this window's panel, as its computer frame's card does.
 *
 *   PINNED ┌ ● Build fix   ┐ ┌ ● Release notes · Mac mini ┐
 *
 * Only while the strip shows every computer (its Computer filter is All); the cards come from the same reads as the
 * computer frames (computerControlStore), so nothing more is asked.
 */
import { useMemo } from 'react';
import { statusColor, statusLabel } from '@/lib/sessionStatusStyle';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { useRemoteChecksStore } from '@/stores/remoteChecksStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { showRemoteSession } from './showRemoteSession';
import styles from '@/styles/modules/RemoteComputerFrames.module.css';

interface Card {
  computerId: string;
  computerName: string;
  sessionId: string;
  title: string;
  status: string;
}

export default function RemoteBuiltinCards({ kind, vertical = false }: { kind: 'pinned' | 'recent'; vertical?: boolean }) {
  const byComputer = useComputerControlStore((s) => s.byComputer);
  const computers = useRemoteChecksStore((s) => s.computers);
  const recent = useRemoteViewStore((s) => s.recent);

  const cards = useMemo((): Card[] => {
    const nameOf = (id: string) => computers.find((c) => c.id === id)?.name ?? 'Another computer';
    if (kind === 'pinned') {
      return Object.entries(byComputer).flatMap(([computerId, control]) =>
        Object.values(control.rows)
          .filter((row) => row.pinned)
          .map((row) => ({ computerId, computerName: nameOf(computerId), sessionId: row.id, title: row.title, status: row.status })));
    }
    return recent.flatMap((view) => {
      const row = byComputer[view.computerId]?.rows[view.sessionId];
      // A session no longer shared there leaves Recent too.
      if (byComputer[view.computerId] && !row) return [];
      return [{ computerId: view.computerId, computerName: view.computerName, sessionId: view.sessionId, title: row?.title ?? 'Session', status: row?.status ?? 'unknown' }];
    });
  }, [kind, byComputer, computers, recent]);

  return cards.map((card) => (
    <RemoteBuiltinCard key={`${card.computerId}:${card.sessionId}`} card={card} kind={kind} vertical={vertical} />
  ));
}

export function RemoteBuiltinCard({ card: c, kind, vertical }: {
  card: Card;
  kind: 'pinned' | 'recent';
  vertical: boolean;
}) {
  const shown = useRemoteViewStore((s) => s.shown);
  const current = shown?.computerId === c.computerId && shown.sessionId === c.sessionId;
  return (
    <button
      type="button"
      className={`${styles.card}${vertical ? ` ${styles.cardRow}` : ''}`}
      onClick={() => showRemoteSession(c.computerId, c.computerName, c.sessionId)}
      aria-current={current ? 'true' : undefined}
      aria-label={`${c.title}, ${statusLabel(c.status)}, on ${c.computerName}`}
      title={`${c.title} · ${statusLabel(c.status)} · on ${c.computerName}`}
      data-testid={`remote-${kind}-${c.sessionId}`}
    >
      <span className={styles.cardTop}>
        <span className={styles.dot} style={{ background: statusColor(c.status) }} aria-hidden="true" />
        <span className={styles.title}>{c.title}</span>
      </span>
      <span className={styles.age}>{c.computerName}</span>
    </button>
  );
}
