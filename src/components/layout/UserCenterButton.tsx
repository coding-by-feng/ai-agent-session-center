import { lazy, Suspense, useEffect, useRef } from 'react';
import { IS_LITE } from '@/lib/edition';
import { getClientId } from '@/lib/deviceIdentity';
import { hostedParent } from '@/lib/hosted';
import { useT } from '@/stores/languageStore';
import { usePresenceStore, isLocalDevice } from '@/stores/presenceStore';
import { useUiStore } from '@/stores/uiStore';
import IconButton from '@/components/ui/IconButton';
import styles from '@/styles/modules/UserCenter.module.css';
import { HEADER_CENTER, PAGE_CENTER, REQUEST_USER_CENTER } from './userCenterEvents';

const UserCenter = IS_LITE ? null : lazy(() => import('./UserCenter'));

export default function UserCenterButton() {
  const t = useT();
  const local = usePresenceStore((s) => isLocalDevice(s.devices, getClientId()));
  const active = useUiStore((s) => s.activeModal);
  const trigger = useRef<HTMLButtonElement>(null);
  const allowed = local && !hostedParent();

  // The header can disappear while a session opens. A stale activeModal id
  // would block other dialogs and must not reopen the account on reconnect.
  useEffect(() => {
    if (!allowed) return;
    return () => {
      const ui = useUiStore.getState();
      if (ui.activeModal === HEADER_CENTER || ui.activeModal === PAGE_CENTER) ui.closeModal();
    };
  }, [allowed]);

  if (!allowed || !UserCenter) return null;
  const open = () => {
    trigger.current?.focus();
    if (document.dispatchEvent(new Event(REQUEST_USER_CENTER, { cancelable: true }))) {
      useUiStore.getState().openModal(HEADER_CENTER);
    }
  };
  return (
    <>
      <IconButton ref={trigger} label={t('header.userCenter')} className={styles.trigger} aria-haspopup="dialog" onClick={open}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="9" r="3.2" />
          <path d="M5 19a7.5 7.5 0 0 1 14 0" />
        </svg>
      </IconButton>
      {active === HEADER_CENTER && <Suspense fallback={null}><UserCenter /></Suspense>}
    </>
  );
}
