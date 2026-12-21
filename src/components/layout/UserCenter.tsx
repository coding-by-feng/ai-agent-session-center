import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import CloudSessionProvider from '@/components/resources/cloud/CloudSessionProvider';
import CloudAccountPanel from '@/components/resources/cloud/CloudAccountPanel';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { buttonClass } from '@/components/ui/buttonClass';
import { useT } from '@/stores/languageStore';
import { useUiStore } from '@/stores/uiStore';
import styles from '@/styles/modules/UserCenter.module.css';
import { HEADER_CENTER, OPEN_DEVICE_SETTINGS, PAGE_CENTER } from './userCenterEvents';

export default function UserCenter({ inPage = false, onClose }: { inPage?: boolean; onClose?: () => void }) {
  const t = useT();
  const closeModal = useUiStore((s) => s.closeModal);
  const openModal = useUiStore((s) => s.openModal);
  const [trigger] = useState(() => document.activeElement);
  const finish = () => {
    onClose?.();
    if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
  };
  function openDevices() {
    closeModal();
    finish();
    document.dispatchEvent(new Event(OPEN_DEVICE_SETTINGS));
  }
  return createPortal(
    <Modal modalId={inPage ? PAGE_CENTER : HEADER_CENTER} title={t('header.userCenter')} panelClassName={styles.dialog} onClose={finish}>
      <nav className={styles.destinations} aria-label={t('header.userCenter')}>
        <Button onClick={openDevices}>{t('center.security')}</Button>
        <Link
          className={buttonClass()}
          to="/resources?section=machines"
          onClick={() => { closeModal(); finish(); }}
        >
          {t('center.machines')}
        </Link>
        <Button onClick={() => { finish(); openModal('settings'); }}>{t('header.settings')}</Button>
      </nav>
      <div className={styles.content}>
        {inPage ? <CloudAccountPanel /> : <CloudSessionProvider><CloudAccountPanel /></CloudSessionProvider>}
      </div>
    </Modal>,
    document.body,
  );
}
