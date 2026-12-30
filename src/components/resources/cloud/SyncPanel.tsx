/**
 * SyncPanel — the RESOURCES **Sync** tab (Dec 17 2026): what this Mac has saved to the AASC Cloud
 * account, and what still has to move between it and the cloud. It brings back AASC-62's sync list
 * (removed Nov 13 2026), lighter: one **Sync N now**, groups that read top to bottom (Needs you →
 * Ready → Synced, then Stopped and Removed folded away), and one action per row only where a choice is
 * needed (Choose…: Keep mine / Use cloud's, or the OK a memory file needs).
 *
 *   Sync with your account          3 to sync · 41 synced   [Check again] [Sync 3 now]
 *   NEEDS YOU (1)
 *     tdd       Claude skill   Changed in both places            [Choose…]
 *   READY (2)
 *     aasc      Claude skill   Changed on this Mac · cloud has v3
 *   ▸ SYNCED (41)
 *
 * Saving something new stays in the Library (the detail pane's Save to cloud, or Select). Nothing
 * moves by itself: files move only on Sync now, as before. The list is read by the view
 * (useSyncAutoload: on connect, a connection change and every scan) and by Check again.
 */
import { useState } from 'react';
import type { SyncItem } from '@/types/cloudResources';
import { SYNC_GROUPS, SYNC_STATE_INFO, syncGroup, syncVersionText, type SyncGroup } from '@/lib/cloudSyncStates';
import { cloudApi } from '@/lib/cloudApi';
import { cloudCount, resourceKindLabel } from '@/lib/cloudFormat';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import EmptyState from '@/components/ui/EmptyState';
import SectionHeader from '@/components/ui/SectionHeader';
import { cacheKey } from './cloudCache';
import { useCloudAction, useCloudSession } from './cloudSession';
import { cloudNotice } from './cloudNoticeText';
import { openCloudDialog } from './cloudActions';
import { followJobs, reloadSyncStatus, useSyncStatus } from './syncStatusStore';
import { syncAllPlan } from './syncPlan';
import styles from '@/styles/modules/SyncPanel.module.css';

/** Groups shown open; the rest start folded (they need nothing from you). */
const OPEN_GROUPS: ReadonlySet<SyncGroup> = new Set(['needs-you', 'waiting']);
const GROUP_LABELS: Readonly<Record<SyncGroup, string>> = {
  'needs-you': 'Needs you',
  waiting: 'Ready to sync',
  synced: 'Synced',
  stopped: 'Stopped on this Mac',
  removed: 'Removed from cloud',
};

export default function SyncPanel({ onConnect }: { onConnect: () => void }) {
  const session = useCloudSession();
  const binding = session.status.connection;
  const sync = useSyncStatus(cacheKey(binding));
  const action = useCloudAction();
  const [note, setNote] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<SyncGroup>>(OPEN_GROUPS);
  const connected = session.status.state === 'connected' && !session.changed;

  // Until the first answer, nothing is known: not "Connect", which a signed-in computer flashed on every open.
  if (!session.loaded) return <EmptyState fill busy title="Checking AASC Cloud…" />;
  const notice = cloudNotice(session);
  if (notice && (session.error || session.status.state !== 'disconnected')) {
    return (
      <EmptyState
        fill
        title={notice.title}
        hint={notice.hint}
        action={
          <Button
            disabled={session.checking}
            aria-busy={session.checking || undefined}
            onClick={() => (notice.action === 'connect' ? onConnect() : session.refresh(true))}
          >
            {session.checking ? 'Checking…' : notice.label}
          </Button>
        }
      />
    );
  }
  if (!connected) {
    return (
      <EmptyState
        fill
        title="Connect this computer to your AASC Cloud account to sync skills, memory and rules between your devices."
        hint="Projects sync through GitHub instead: see the Projects tab."
        action={<Button variant="primary" onClick={onConnect}>Connect</Button>}
      />
    );
  }
  const items = sync.value?.items ?? [];
  if (!sync.value) {
    if (sync.error) {
      return (
        <EmptyState
          fill
          tone="error"
          title={sync.error}
          action={<Button onClick={() => binding && void reloadSyncStatus(binding)}>Try again</Button>}
        />
      );
    }
    return <EmptyState fill busy title="Reading what is saved to your account…" />;
  }
  if (items.length === 0) {
    return (
      <EmptyState
        fill
        title="Nothing is saved to your account yet."
        hint="Open a skill, rule or memory file in Library and choose Save to cloud. Your other devices then get it here with Sync now."
      />
    );
  }

  const { moving, asks } = syncAllPlan(items);
  const synced = items.filter((i) => i.state === 'synced').length;
  const groups = SYNC_GROUPS.map((g) => ({ ...g, items: items.filter((i) => syncGroup(i) === g.id) })).filter(
    (g) => g.items.length > 0,
  );

  const syncNow = () => {
    const ids = moving.map((i) => i.resourceId);
    setNote(null);
    action.run(
      (b, s) => cloudApi.syncNow({ only: ids }, b, s),
      (result) => {
        if (binding) followJobs(result.jobs, binding, ids);
        const moved = ids.length - result.skipped.length;
        setNote(
          [moved > 0 ? `Syncing ${cloudCount(moved, 'resource')}.` : '', ...result.skipped.map((x) => `${x.name}: ${x.reason}`)]
            .filter(Boolean)
            .join(' '),
        );
      },
    );
  };
  const toggle = (id: SyncGroup) =>
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section className={styles.panel} aria-label="Sync with your account">
      <div className={styles.toolbar}>
        <p className={styles.summary} aria-live="polite">
          {[
            moving.length + asks.length > 0 ? `${moving.length + asks.length} to sync` : 'Everything is in step',
            `${synced} synced`,
            sync.stale ? 'checking…' : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <Button
          size="sm"
          disabled={sync.loading}
          aria-busy={sync.loading || undefined}
          onClick={() => binding && void reloadSyncStatus(binding)}
        >
          Check again
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!moving.length || action.busy || sync.busy}
          aria-busy={action.busy || sync.busy || undefined}
          title={moving.length ? undefined : 'Nothing can move without a choice from you.'}
          onClick={syncNow}
        >
          {moving.length ? `Sync ${moving.length} now` : 'Sync now'}
        </Button>
      </div>
      {(note || action.error || sync.error) && (
        <p className={styles.note} role={action.error || sync.error ? 'alert' : 'status'}>
          {action.error ?? note ?? sync.error}
        </p>
      )}
      {groups.map((g) => {
        const open = openGroups.has(g.id);
        const listId = `sync-group-${g.id}`;
        return (
          <div key={g.id} className={styles.group}>
            <SectionHeader
              label={GROUP_LABELS[g.id]}
              count={g.items.length}
              collapsed={!open}
              onToggle={() => toggle(g.id)}
              controls={listId}
            />
            {open && (
              <ul id={listId} className={styles.list}>
                {g.items.map((i) => (
                  <SyncRow key={i.resourceId} item={i} moving={sync.moving.has(i.resourceId)} busy={action.busy} />
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </section>
  );
}

function SyncRow({ item: i, moving, busy }: { item: SyncItem; moving: boolean; busy: boolean }) {
  const info = SYNC_STATE_INFO[i.state];
  const version = syncVersionText(i);
  const asks = i.state === 'conflict' || (i.memory && ['local-changed', 'cloud-newer', 'cloud-only'].includes(i.state));
  return (
    <li className={styles.row}>
      <span className={styles.name}>{i.name}</span>
      <span className={styles.kind}>{resourceKindLabel(i.agent, i.kind)}</span>
      <span className={styles.state}>
        <Chip tone={moving ? 'info' : info.tone}>{moving ? 'Syncing…' : info.label}</Chip>
        {version && <span className={styles.version}>{version}</span>}
        {i.state === 'blocked' && i.reason && <span className={styles.version}>{i.reason}</span>}
      </span>
      <span className={styles.action}>
        {asks && (
          <Button
            size="sm"
            disabled={busy || moving}
            aria-label={`Choose how to sync ${i.name}`}
            onClick={() => openCloudDialog({ kind: i.state === 'conflict' ? 'resolve' : 'sync', item: i })}
          >
            Choose…
          </Button>
        )}
      </span>
    </li>
  );
}
