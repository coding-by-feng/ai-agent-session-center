/**
 * AccountSettings — Settings › Account (Dec 23 2026; it was the header's User Center). Two links
 * out, then this Mac's AASC Cloud account (CloudAccountPanel). Offered only where the account is
 * (`useAccountOffered`); loaded lazily, so the cloud panel never weighs on the first paint.
 *
 * On RESOURCES and AGENDA it uses the page's own cloud session (`usePageCloudSession`), so there is
 * one status poll and one account epoch; anywhere else it runs its own. Both links close Settings
 * and give focus back to the header button before they open anything, so no dialogs stack.
 */
import { lazy, Suspense } from 'react';
import { Link } from 'react-router';
import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import { buttonClass } from '@/components/ui/buttonClass';
import { OPEN_DEVICE_SETTINGS } from '@/components/layout/userCenterEvents';
import CloudSessionProvider from '@/components/resources/cloud/CloudSessionProvider';
import { usePageCloudSession } from '@/components/resources/cloud/pageCloudSession';
import { useT } from '@/stores/languageStore';
import { useUiStore } from '@/stores/uiStore';
import styles from '@/styles/modules/AccountSettings.module.css';
import { focusSettingsTrigger } from './accountOffered';

const CloudAccountPanel = lazy(() => import('@/components/resources/cloud/CloudAccountPanel'));

function leaveSettings(): void {
  useUiStore.getState().closeModal();
  focusSettingsTrigger();
}

export default function AccountSettings() {
  const t = useT();
  const page = usePageCloudSession();
  return (
    <div>
      <nav className={styles.destinations} aria-label={t('settings.tab.account')}>
        <Button
          onClick={() => {
            leaveSettings();
            document.dispatchEvent(new Event(OPEN_DEVICE_SETTINGS));
          }}
        >
          {t('center.security')}
        </Button>
        <Link className={buttonClass()} to="/resources?section=machines" onClick={leaveSettings}>
          {t('center.machines')}
        </Link>
      </nav>
      <div className={styles.content}>
        {/* One element whichever session it uses, so a page arriving or leaving never remounts the panel mid-action. */}
        <CloudSessionProvider borrow={page}>
          <Suspense fallback={<EmptyState busy title={t('settings.account.loading')} />}>
            <CloudAccountPanel />
          </Suspense>
        </CloudSessionProvider>
      </div>
    </div>
  );
}
