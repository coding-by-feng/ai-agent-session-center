/**
 * CloudAccountButton — the ☁ at the end of the RESOURCES tab row and on AGENDA. It says which device this computer is
 * in the cloud, or that it isn't connected, and opens the User Center (Settings › Account; its own dialog until
 * Dec 28 2026). It also lends the page's cloud session to the User Center, so both act in one account epoch.
 *
 *   Library · Sync · Projects                    ☁ kason-mac   ⟳ Rescan
 */
import { useEffect, useRef, useState } from 'react';
import Button from '@/components/ui/Button';
import { CloudAccountIcon } from '@/components/ui/icons';
import { useAccountOffered } from '@/components/settings/accountOffered';
import { useUiStore } from '@/stores/uiStore';
import type { CloudStatus } from '@/types/cloud';
import styles from '@/styles/modules/CloudResources.module.css';
import { useCloudSession } from './cloudSession';
import { lendPageCloudSession, returnPageCloudSession } from './pageCloudSession';

/** What the button says, and how a screen reader hears it. A failed status read says so rather
 *  than "Not connected": the provider reports no connection then, but it never knew. */
function accountWords(status: CloudStatus, loaded: boolean, failed: boolean): { text: string; spoken: string } {
  if (!loaded) return { text: 'Cloud', spoken: 'Cloud account: checking' };
  if (failed) return { text: 'Cloud', spoken: 'Cloud account: status unavailable' };
  const device = status.connection?.deviceName;
  if (status.state === 'revoked') return { text: 'Reconnect', spoken: 'Cloud account: reconnect needed' };
  if (device) return { text: device, spoken: `Cloud account: ${device}, ${status.state}` };
  return { text: 'Not connected', spoken: 'Cloud account: not connected' };
}

export default function CloudAccountButton({
  className,
  onClose,
  label,
}: {
  className?: string;
  /** After Settings closes (ResourcesView drops an old Connection link from the URL; AGENDA reads its sync again). */
  onClose?: () => void;
  /** What the button says instead of the device name (AGENDA says whether its tasks sync). */
  label?: { text: string; spoken: string };
}) {
  const session = useCloudSession();
  const { status, loaded, error } = session;
  const activeModal = useUiStore((s) => s.activeModal);
  const openUserCenter = useUiStore((s) => s.openUserCenter);
  // Settings › Account borrows this page's session rather than starting a second status poll or
  // acting outside the page's account epoch (Dec 23 2026; it was the User Center's claim event).
  const offered = useAccountOffered();
  const [owner] = useState(() => Symbol('page-cloud-session'));
  useEffect(() => {
    if (offered) lendPageCloudSession(owner, session);
    else returnPageCloudSession(owner);
  }, [offered, owner, session]);
  useEffect(() => () => returnPageCloudSession(owner), [owner]);
  // Settings › Account can change what this page shows (AGENDA's "tasks sync" label): when Settings
  // closes, run the page's onClose, so it re-reads at once, not at its next poll.
  const settingsOpen = activeModal === 'settings';
  const wasSettingsOpen = useRef(settingsOpen);
  useEffect(() => {
    if (wasSettingsOpen.current && !settingsOpen) onClose?.();
    wasSettingsOpen.current = settingsOpen;
  }, [settingsOpen, onClose]);
  const words = label ?? accountWords(status, loaded, Boolean(error));
  return (
    <Button
      className={className ? `${styles.accountButton} ${className}` : styles.accountButton}
      icon={<CloudAccountIcon />}
      aria-label={words.spoken}
      aria-haspopup="dialog"
      title={words.text}
      onClick={() => openUserCenter()}
    >
      <span className={styles.accountName}>{words.text}</span>
    </Button>
  );
}
