/**
 * DevicesPanel — what the header's device chip opens on this computer (Dec 28 2026): what waits for Allow, the
 * computers to switch to, the phones, and "+ Add a device". The settings it used to hold in a second tab are in the
 * User Center (Settings › Account), one press away at "Manage devices…".
 */
import { useEffect, useRef, useState } from 'react';
import AddDevice from '@/components/account/AddDevice';
import { PageHead } from '@/components/account/parts';
import { PendingDevices } from '@/components/account/PendingDevice';
import { XClaudeServerList } from './XClaudeDevices';
import Button from '@/components/ui/Button';
import { usePairings } from '@/hooks/usePairings';
import { useRemoteComputers, type RemoteComputersState } from '@/hooks/useRemoteComputers';
import { useT } from '@/stores/languageStore';
import { useUiStore } from '@/stores/uiStore';
import center from '@/styles/modules/UserCenter.module.css';
import styles from '@/styles/modules/DevicesSwitcher.module.css';
import type { RemoteComputersAPI } from '@/types/electron';
import DevicesSwitcher from './DevicesSwitcher';
import PhonesFrame from './PhonesFrame';
import RemoteComputers from './RemoteComputers';

export interface DevicesPanelProps {
  /** `switcher`: the account's computers (desktop app); `remotes`: an app without them; `none`: a browser. */
  computers: 'switcher' | 'remotes' | 'none';
  onLeave: () => void;
  focusOnOpen: boolean;
}

interface Computers { api: RemoteComputersAPI; list: RemoteComputersState }

export default function DevicesPanel(props: DevicesPanelProps) {
  const api = window.electronAPI?.remotes;
  return api && props.computers !== 'none' ? <WithComputers {...props} api={api} /> : <Panel {...props} remotes={null} />;
}

function WithComputers({ api, ...props }: DevicesPanelProps & { api: RemoteComputersAPI }) {
  const list = useRemoteComputers(api);
  return <Panel {...props} remotes={{ api, list }} />;
}

function Panel({ computers, onLeave, focusOnOpen, remotes }: DevicesPanelProps & { remotes: Computers | null }) {
  const t = useT();
  const pairings = usePairings();
  const [adding, setAdding] = useState(false);
  /** Back from Add a device: focus returns to the button that opened it. */
  const [cameBack, setCameBack] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!adding && cameBack) addButton.current?.focus();
  }, [adding, cameBack]);

  if (adding) {
    return (
      <div className={`${center.center} ${styles.adding}`}>
        <PageHead title={t('uc.add')} onBack={() => { setAdding(false); setCameBack(true); }} backLabel={t('uc.devices')} />
        <AddDevice pairings={pairings} signedIn={pairings.state?.accountEnroll?.email != null} remotes={remotes} />
      </div>
    );
  }

  const phones = <PhonesFrame pairings={pairings} />;
  const footer = (
    <div className={styles.footer}>
      <Button ref={addButton} size="sm" onClick={() => setAdding(true)}>+ {t('uc.add')}</Button>
      <Button size="sm" variant="quiet" onClick={() => { onLeave(); useUiStore.getState().openUserCenter(); }}>{t('uc.panel.manage')}</Button>
    </div>
  );
  return (
    <div>
      {computers === 'switcher' && remotes?.api.xclaude && <XClaudeServerList request={remotes.api.xclaude} />}
      {pairings.devices.some((d) => d.status === 'pending') && (
        <div className={`${center.warns} ${styles.waiting}`}><PendingDevices pairings={pairings} /></div>
      )}
      {computers === 'switcher' && remotes
        ? (
          <DevicesSwitcher
            api={remotes.api} remotes={remotes.list} onLeave={onLeave} focusOnOpen={focusOnOpen && !cameBack}
            phones={phones} footer={footer} addButtonRef={addButton}
          />
        )
        : <div className={styles.switcher}>{computers === 'remotes' && <RemoteComputers />}{phones}{footer}</div>}
    </div>
  );
}
