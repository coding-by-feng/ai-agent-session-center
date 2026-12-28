/**
 * ThisComputerPage — who can get into this computer and what they see: signing in, sharing, and how it is reached
 * (Dec 28 2026; it was the header panel's "This computer" tab and RESOURCES › Machines › Remote access).
 */
import { useEffect, useState } from 'react';
import Button from '@/components/ui/Button';
import { showToast } from '@/components/ui/ToastContainer';
import type { Pairings } from '@/hooks/usePairings';
import { cloudApi } from '@/lib/cloudApi';
import type { MessageKey } from '@/lib/i18n';
import { ACCOUNT_ADDRESS_KINDS, loadMachineSettings, type MachineAccountSettings } from '@/lib/machineAccountApi';
import { setAccountEnroll } from '@/lib/mobilePairingApi';
import { useT } from '@/stores/languageStore';
import { useMachineAccountStore, withWaiting } from '@/stores/machineAccountStore';
import { useSessionStore } from '@/stores/sessionStore';
import styles from '@/styles/modules/UserCenter.module.css';
import { Group, Line, SwitchLine } from './parts';
import PasswordLines from './PasswordLines';
import type { RemoteAccessView } from '@/types/remoteAccess';
import type { RemoteAccessState } from './useRemoteAccessView';
import type { Flag } from './useSharing';
import { reason } from './words';

/** How often the settings are read again while the account is still being told. */
const PENDING_POLL_MS = 3_000;
const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';

export interface ThisComputerPageProps {
  password: boolean | null;
  onPassword: () => void;
  shareNew: Flag;
  secrets: Flag;
  pairings: Pairings;
  remoteAccess: RemoteAccessState;
  /** This computer has a working account: the settings about it have something to act on. */
  signedIn: boolean;
}

export default function ThisComputerPage(props: ThisComputerPageProps) {
  const { password, onPassword, shareNew, secrets, pairings, remoteAccess, signedIn } = props;
  const t = useT();
  return (
    <>
      <Group title={t('uc.signing')}>
        <div className={styles.box}><PasswordLines enabled={password} onEnabled={onPassword} /></div>
      </Group>
      <Group title={t('uc.sharing')}>
        <div className={styles.box}>
          <SwitchLine
            title={t('uc.shareNew')} detail={t('uc.shareNew.hint')}
            checked={shareNew.on === true} disabled={shareNew.on === null} busy={shareNew.busy} onChange={shareNew.set}
          />
          <OpenSessions />
          <SwitchLine
            title={t('uc.secrets')} detail={t(secrets.on ? 'uc.secrets.on' : 'uc.secrets.off')}
            checked={secrets.on === true} disabled={secrets.on === null} busy={secrets.busy} onChange={secrets.set}
          />
        </div>
      </Group>
      <Reaching pairings={pairings} remoteAccess={remoteAccess} signedIn={signedIn} />
    </>
  );
}

function OpenSessions() {
  const t = useT();
  const sessions = useSessionStore((s) => s.sessions);
  const [busy, setBusy] = useState(false);
  const live = [...sessions.values()].filter((s) => s.status !== 'ended');
  const shared = live.filter((s) => s.remoteVisible === true).length;
  const shareAll = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/sessions/share-all', { method: 'POST' });
      if (!res.ok) throw new Error(String(res.status));
      showToast(t('uc.sharedAll'), 'success');
    } catch {
      showToast(t('uc.settingFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Line
      title={t('uc.openNow')}
      detail={live.length === 0 ? t('uc.openNow.none') : t('uc.openNow.count', { shared, count: live.length })}
    >
      {shared < live.length ? <Button disabled={busy} onClick={() => void shareAll()}>{t('uc.shareAll')}</Button> : null}
    </Line>
  );
}

/** What the account is told about this computer; null until read, or from a computer without these settings. */
function useMachineSettings(enabled: boolean): { settings: MachineAccountSettings | null; error: string | null } {
  const saved = useMachineAccountStore((s) => s.saved);
  const waiting = useMachineAccountStore((s) => s.waiting);
  const saveError = useMachineAccountStore((s) => s.error);
  const adopt = useMachineAccountStore((s) => s.adopt);
  const [readError, setReadError] = useState<string | null>(null);
  const pending = saved?.publisher.state === 'pending';

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    const read = (first: boolean) => {
      // A save still going out answers with something newer than a read made now.
      if (useMachineAccountStore.getState().saving) return;
      loadMachineSettings(controller.signal).then(
        (next) => { if (!controller.signal.aborted) { adopt(next, first); setReadError(null); } },
        (err: unknown) => { if (first && !controller.signal.aborted) setReadError(reason(err)); },
      );
    };
    if (!pending) {
      read(true);
      return () => controller.abort();
    }
    const timer = setInterval(() => read(false), PENDING_POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [enabled, pending, adopt]);

  return { settings: saved === null ? null : withWaiting(saved, waiting), error: readError ?? saveError };
}

const PUBLISHER_WORDS: Readonly<Record<string, MessageKey>> = {
  pending: 'uc.pub.pending',
  'no-cloud': 'uc.pub.no-cloud',
  'pairing-off': 'uc.pub.pairing-off',
  'no-password': 'uc.pub.no-password',
  'no-address': 'uc.pub.no-address',
  'needs-sign-in': 'uc.pub.needs-sign-in',
  unsupported: 'uc.pub.unsupported',
  failed: 'uc.pub.failed',
};

function Reaching({ pairings, remoteAccess, signedIn }: Pick<ThisComputerPageProps, 'pairings' | 'remoteAccess' | 'signedIn'>) {
  const t = useT();
  const { settings, error } = useMachineSettings(signedIn);
  const change = useMachineAccountStore((s) => s.change);
  const saving = useMachineAccountStore((s) => s.saving);
  return (
    <Group title={t('uc.reach')}>
      <div className={styles.box}>
        {signedIn && settings && (
          <SwitchLine
            title={t('uc.reach.account')}
            detail={settings.pinned.showOnAccount ? t('uc.reach.pinned')
              : settings.showOnAccount && PUBLISHER_WORDS[settings.publisher.state]
                ? t(PUBLISHER_WORDS[settings.publisher.state]) : t('uc.reach.account.hint')}
            checked={settings.showOnAccount} disabled={settings.pinned.showOnAccount} busy={saving}
            onChange={(to) => change({ set: 'showOnAccount', to })}
          />
        )}
        {signedIn && <PhonesConnect pairings={pairings} />}
        {signedIn && settings && (
          <SwitchLine
            title={t('uc.reach.computers')}
            detail={t(settings.pinned.computerEnroll ? 'uc.reach.pinned' : settings.computerEnroll === 'auto' ? 'uc.reach.computers.on' : 'uc.reach.computers.hint')}
            checked={settings.computerEnroll === 'auto'} disabled={settings.pinned.computerEnroll} busy={saving}
            onChange={(on) => change({ set: 'computerEnroll', to: on ? 'auto' : 'ask' })}
          />
        )}
        {signedIn && settings && <Addresses settings={settings} />}
        <Tailscale remoteAccess={remoteAccess} />
      </div>
      {signedIn && error && <p className={styles.error} role="alert">{error}</p>}
    </Group>
  );
}

function PhonesConnect({ pairings }: { pairings: Pairings }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = pairings.state?.accountEnroll ?? null;
  if (state === null || state.blocked === 'no-cloud') return null;
  const blocked = state.blocked ?? null;
  const detail = blocked === 'no-password' ? t('uc.reach.phones.noPassword')
    : blocked === 'pairing-off' ? t('uc.reach.phones.off')
      : state.email ? t('uc.reach.phones.hint', { email: state.email }) : t('uc.reach.phones.noEmail');
  const set = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      pairings.setAccountEnroll(await setAccountEnroll(on));
    } catch (err) {
      setError(reason(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SwitchLine
      title={t('uc.reach.phones')} detail={detail} checked={state.enabled} disabled={blocked !== null} busy={busy}
      onChange={(on) => void set(on)}
      under={error && <p className={styles.error} role="alert">{error}</p>}
    />
  );
}

function Addresses({ settings }: { settings: MachineAccountSettings }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const change = useMachineAccountStore((s) => s.change);
  const saving = useMachineAccountStore((s) => s.saving);
  const { addresses, publisher, showOnAccount } = settings;
  const names = ACCOUNT_ADDRESS_KINDS.filter((kind) => addresses[kind]).map((kind) => t(`uc.address.${kind}`));
  const chosen = names.length === 0 ? t('uc.addresses.none')
    : names.reduce((said, name, i) => (i === names.length - 1 ? t('uc.and', { a: said, b: name }) : `${said}, ${name}`));
  return (
    <Line
      title={t('uc.addresses')}
      detail={showOnAccount ? chosen : t('uc.addresses.off')}
      under={open && showOnAccount && (
        <div className={styles.checks} role="group" aria-label={t('uc.addresses')}>
          {ACCOUNT_ADDRESS_KINDS.map((kind) => (
            <label key={kind} className={styles.check}>
              <input
                type="checkbox" checked={addresses[kind]} aria-busy={saving}
                onChange={(e) => change({ set: 'address', kind, to: e.currentTarget.checked })}
              />
              <span>{t(`uc.address.${kind}`)}{publisher.published?.[kind] ? ` · ${publisher.published[kind]}` : ''}</span>
            </label>
          ))}
        </div>
      )}
    >
      {showOnAccount
        ? <Button aria-expanded={open} onClick={() => setOpen((v) => !v)}>{t(open ? 'uc.addresses.done' : 'uc.addresses.change')}</Button>
        : null}
    </Line>
  );
}

/** Promises the phone nothing this computer has no address for, or couldn't tell the account. */
function connectedWords(address: string | null, publish: RemoteAccessView['publish']['state']): MessageKey {
  if (address === null) return 'uc.ts.noAddress';
  if (publish === 'forbidden') return 'uc.ts.signAgain';
  if (publish === 'unsupported') return 'uc.ts.unsupported';
  if (publish === 'failed') return 'uc.ts.failed';
  return 'uc.ts.connected';
}

function Tailscale({ remoteAccess }: { remoteAccess: RemoteAccessState }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { view, recheck } = remoteAccess;
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(reason(err));
    } finally {
      setBusy(false);
    }
  };
  if (view === null) return <Line title={t('uc.address.tailnet')} detail={t('uc.ts.checking')} />;
  const { state, address, canOpenApp } = view.tailscale;
  const connected = state === 'connected';
  const detail = connected
    ? [t(connectedWords(address, view.publish.state)), address].filter(Boolean).join(' · ')
    : t(state === 'not-installed' ? 'uc.ts.missing' : 'uc.ts.stopped');
  return (
    <Line title={t('uc.address.tailnet')} detail={detail} under={error && <p className={styles.error} role="alert">{error}</p>}>
      {connected ? null : (
        <div className={styles.meActions}>
          <Button variant="quiet" disabled={busy} onClick={() => void act(recheck)}>{t('uc.ts.recheck')}</Button>
          {state === 'not-installed' && (
            <Button onClick={() => window.open(TAILSCALE_DOWNLOAD_URL, '_blank', 'noopener')}>{t('uc.ts.get')}</Button>
          )}
          {state !== 'not-installed' && canOpenApp && (
            <Button disabled={busy} onClick={() => void act(() => cloudApi.openTailscale())}>{t('uc.ts.open')}</Button>
          )}
        </div>
      )}
    </Line>
  );
}
