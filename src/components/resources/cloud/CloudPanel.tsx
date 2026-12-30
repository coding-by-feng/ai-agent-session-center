/**
 * CloudPanel — RESOURCES › Projects: this Mac's project folders and the GitHub projects saved to
 * AASC Cloud (AASC-63). Until Nov 13 2026 it also held Cloud sync (removed) and Connection (now the
 * cloud account dialog, CloudAccountButton). Lazy-loaded by ResourcesView, which provides the cloud
 * session (CloudSessionProvider).
 *
 * It stays mounted (hidden) once opened, so a running job or a draft survives a switch to another
 * tab and back.
 */
import type { ResourceCatalog } from '@/types/resources';
import CloudProjects from './CloudProjects';
import CloudNotice from './CloudNotice';
import { useCloudSession } from './cloudSession';
import styles from '@/styles/modules/CloudResources.module.css';

export default function CloudPanel({
  catalog,
  open,
  onConnect,
}: {
  catalog: ResourceCatalog;
  /** Projects is the open RESOURCES tab. */
  open: boolean;
  /** Opens the cloud account. */
  onConnect: () => void;
}) {
  const { loaded } = useCloudSession();
  return (
    <div className={styles.panel}>
      <CloudNotice onConnect={onConnect} />
      {loaded && <CloudProjects visible={open} catalog={catalog} />}
    </div>
  );
}
