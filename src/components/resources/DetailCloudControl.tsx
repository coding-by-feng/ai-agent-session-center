/**
 * DetailCloudControl — the detail pane's cloud control (Dec 17 2026), for every type the cloud can
 * carry (skill, command, rule, agent, instructions, memory), not only skills: **Save to cloud** for
 * one that isn't saved yet (the AASC-62 review dialog), else its sync state as a chip. What moves,
 * and every choice, lives on the Sync tab. Nothing shows without a cloud connection, or for a
 * plugin, system or linked resource.
 */
import type { ResourceSummary } from '@/types/resources';
import { SYNC_STATE_INFO, canSaveToCloud } from '@/lib/cloudSyncStates';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import { cacheKey } from './cloud/cloudCache';
import { useCloudSession } from './cloud/cloudSession';
import { openCloudDialog } from './cloud/cloudActions';
import { useSyncStatus } from './cloud/syncStatusStore';

export default function DetailCloudControl({ summary }: { summary: ResourceSummary }) {
  const session = useCloudSession();
  const sync = useSyncStatus(cacheKey(session.status.connection));
  const connected = session.status.state === 'connected' && !session.changed;
  if (!connected || !canSaveToCloud(summary)) return null;
  const item = sync.byCatalog.get(summary.id);
  if (sync.moving.has(summary.id) || (item && sync.moving.has(item.resourceId))) {
    return <Chip tone="info">Syncing…</Chip>;
  }
  if (item) {
    const info = SYNC_STATE_INFO[item.state];
    return <Chip tone={info.tone} title="Saved to your AASC Cloud account. The Sync tab moves it.">{`☁ ${info.label}`}</Chip>;
  }
  // Until the first sync read lands, an unsaved and a saved resource look the same: say nothing.
  if (!sync.value) return null;
  return (
    <Button size="sm" onClick={() => openCloudDialog({ kind: 'save', catalogIds: [summary.id] })}>
      Save to cloud
    </Button>
  );
}
