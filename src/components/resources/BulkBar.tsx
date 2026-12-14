/**
 * BulkBar — what a Library selection can do, pinned under the rows (Oct 23 2026; removed in
 * v2.10.78 with the Cloud sync tab, restored Dec 7 2026 as Save to cloud + Sync now).
 *
 *   2 selected                                   [Clear]
 *   [Save to cloud]  [Sync 1 now]
 *   tdd changed here and in the cloud  [Choose…]
 *
 * Save to cloud takes the selected resources the cloud can carry, through the AASC-62 review
 * (CloudActionDialogs' SaveDialog: what is added, replaced or blocked, and why). Sync now moves the
 * selected ones that sync and need no choice (`syncNow({ only })`); one changed in both places, or
 * a memory file, is listed with Choose…, which opens its own dialog. Without a cloud connection
 * the bar says so.
 */
import { useState } from 'react';
import type { ResourceSummary } from '@/types/resources';
import type { SyncItem } from '@/types/cloudResources';
import { canSaveToCloud } from '@/lib/cloudSyncStates';
import { cloudApi } from '@/lib/cloudApi';
import { cloudCount } from '@/lib/cloudFormat';
import Button from '@/components/ui/Button';
import { cacheKey } from './cloud/cloudCache';
import { useCloudAction, useCloudSession } from './cloud/cloudSession';
import { openCloudDialog } from './cloud/cloudActions';
import { followJobs, useSyncStatus } from './cloud/syncStatusStore';
import { syncPlan } from './cloud/syncPlan';
import lib from '@/styles/modules/ResourceLibrary.module.css';

const askWords = (i: SyncItem) =>
  i.state === 'conflict' ? `${i.name} changed here and in the cloud` : `${i.name} is a memory file`;

export default function BulkBar({
  selected,
  onClear,
  onConnect,
}: {
  /** The checked Library resources. */
  selected: readonly ResourceSummary[];
  onClear: () => void;
  onConnect: () => void;
}) {
  const session = useCloudSession();
  const sync = useSyncStatus(cacheKey(session.status.connection));
  const action = useCloudAction();
  const [note, setNote] = useState<string | null>(null);
  const connected = session.status.state === 'connected' && !session.changed;
  const savable = selected.filter(canSaveToCloud);
  const items = selected
    .map((r) => sync.byCatalog.get(r.id))
    .filter((i): i is SyncItem => !!i);
  const { moving, asks } = syncPlan(items);

  const syncNow = () => {
    const binding = session.status.connection;
    const ids = moving.map((i) => i.resourceId);
    setNote(null);
    action.run(
      (b, s) => cloudApi.syncNow({ only: ids }, b, s),
      (result) => {
        if (binding) followJobs(result.jobs, binding, ids);
        const moved = ids.length - result.skipped.length;
        setNote(
          [
            moved > 0 ? `Syncing ${cloudCount(moved, 'resource')}.` : '',
            ...result.skipped.map((x) => `${x.name}: ${x.reason}`),
          ]
            .filter(Boolean)
            .join(' '),
        );
      },
    );
  };

  return (
    <div className={lib.bulkBar} role="region" aria-label="Selected resources">
      {/* Two deliberate lines: the list column is narrow, and a free wrap left Clear alone on a
          line of its own. */}
      <div className={lib.bulkTop}>
        <span className={lib.bulkCount} aria-live="polite">
          {selected.length} selected
        </span>
        <Button size="sm" variant="quiet" onClick={onClear}>
          Clear
        </Button>
      </div>
      <div className={lib.bulkActions}>
        {connected ? (
          <>
            <Button
              size="sm"
              variant="primary"
              disabled={!savable.length || action.busy}
              title={
                savable.length < selected.length
                  ? `${selected.length - savable.length} of them can't be saved to the cloud (plugin, system or linked resources, or a type the cloud can't carry).`
                  : undefined
              }
              onClick={() => {
                setNote(null);
                openCloudDialog({ kind: 'save', catalogIds: savable.map((r) => r.id), onSaved: onClear });
              }}
            >
              {savable.length && savable.length < selected.length
                ? `Save ${savable.length} to cloud`
                : 'Save to cloud'}
            </Button>
            <Button
              size="sm"
              disabled={!moving.length || action.busy}
              title={moving.length ? undefined : 'None of them has changes to sync.'}
              aria-busy={action.busy || undefined}
              onClick={syncNow}
            >
              {moving.length ? `Sync ${moving.length} now` : 'Sync now'}
            </Button>
          </>
        ) : (
          <Button size="sm" onClick={onConnect}>
            Connect to save to cloud
          </Button>
        )}
      </div>
      {connected &&
        asks.map((i) => (
          <div key={i.resourceId} className={lib.bulkTop}>
            <span className={lib.bulkNote}>{askWords(i)}</span>
            <Button
              size="sm"
              variant="quiet"
              disabled={action.busy}
              onClick={() => openCloudDialog({ kind: i.state === 'conflict' ? 'resolve' : 'sync', item: i })}
            >
              Choose…
            </Button>
          </div>
        ))}
      {(note || action.error) && (
        <p className={lib.bulkNote} role={action.error ? 'alert' : 'status'}>
          {action.error ?? note}
        </p>
      )}
    </div>
  );
}
