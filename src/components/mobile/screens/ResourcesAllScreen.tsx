/**
 * ResourcesAllScreen — Resources → Manage resources (Dec 24 2026): the Mac's own RESOURCES page on the phone, once
 * Full control is open: uninstall and restore, save to and install from the cloud, sync, projects, a folder kept the
 * same on a server, copy or move a project. The page has its own small-screen layout and its own address (section,
 * filters, open item), kept by the frame's MemoryRouter: the phone's address bar holds the phone's screen.
 */
import { lazy, Suspense } from 'react';
import { EmptyState, Screen } from '../kit';
import { FullControlGate } from '../FullControlCard';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import styles from '@/styles/modules/mobile/Resources.module.css';

const ResourcesView = lazy(() => import('@/routes/ResourcesView'));

export default function ResourcesAllScreen() {
  const pop = usePhoneNavStore((s) => s.pop);
  return (
    <Screen title="Manage resources" onBack={pop} backLabel="Back to Resources" scroll={false} testId="phone-resources-all">
      <FullControlGate>
        <div className={styles.everything}>
          <Suspense fallback={<EmptyState live title="Loading…" />}>
            <ResourcesView />
          </Suspense>
        </div>
      </FullControlGate>
    </Screen>
  );
}
