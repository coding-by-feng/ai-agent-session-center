/**
 * AccountHeader — who is signed in on this computer, and the one way in or out. "Sign out…" ends the sign-in at AASC
 * Cloud too (it used to only forget it here), and can take every other device of the account with it.
 */
import { useEffect, useRef, useState } from 'react';
import Button from '@/components/ui/Button';
import { showToast } from '@/components/ui/ToastContainer';
import type { CloudSession } from '@/components/resources/cloud/cloudSession';
import { cloudApi, type AccountDevice } from '@/lib/cloudApi';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/UserCenter.module.css';
import { PersonIcon } from './icons';
import type { SignIn } from './useSignIn';
import { endOnAccount } from './useUserCenterDevices';
import { ago, reason } from './words';

export interface AccountHeaderProps {
  session: CloudSession;
  signIn: SignIn;
  devices: readonly AccountDevice[] | null;
  /** When the agenda last reached the account; null when it hasn't. */
  syncedAt: number | null;
  now: number;
  onDevicesChanged: () => void;
}

export default function AccountHeader({ session, signIn, devices, syncedAt, now, onDevicesChanged }: AccountHeaderProps) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLDivElement>(null);
  const { status, error, loaded } = session;

  if (!loaded) return <p className={styles.sub} role="status">{t('uc.loading')}</p>;
  if (error !== null && status.connection === null) {
    return (
      <div className={styles.me}>
        <div className={styles.avatar}><PersonIcon /></div>
        <p className={styles.sub} role="status">{t('uc.cloud.unreadable')}</p>
        <div className={styles.meActions}><Button onClick={() => session.refresh(true)}>{t('uc.cloud.tryAgain')}</Button></div>
      </div>
    );
  }
  if (signIn.offered) {
    const revoked = status.state === 'revoked';
    return (
      <div className={styles.me}>
        <div className={styles.avatar}><PersonIcon /></div>
        <div>
          <p className={styles.name}>{t(revoked ? 'uc.revoked' : 'uc.notSignedIn')}</p>
          <p className={styles.sub} role={signIn.waiting ? 'status' : undefined}>
            {t(signIn.waiting ? 'uc.signIn.browser' : revoked ? 'uc.revoked.hint' : 'uc.notSignedIn.hint')}
          </p>
          {signIn.error && <p className={styles.error} role="alert">{signIn.error}</p>}
        </div>
        <div className={styles.meActions}>
          {signIn.waiting
            ? <Button onClick={signIn.cancel}>{t('uc.cancel')}</Button>
            : <Button variant="primary" onClick={signIn.start}>{t('uc.signIn')}</Button>}
        </div>
      </div>
    );
  }

  const { connection } = status;
  if (connection === null) return null;
  const name = connection.accountEmail ?? connection.deviceName;
  const offline = status.state === 'offline';
  const detail = [
    t('uc.signedInOn', { device: connection.deviceName }),
    offline ? t('uc.cloud.offline') : syncedAt !== null ? t('uc.synced', { time: ago(t, syncedAt, now) }) : null,
  ].filter(Boolean).join(' · ');
  const close = () => {
    setAsking(false);
    requestAnimationFrame(() => button.current?.querySelector('button')?.focus());
  };
  return (
    <>
      <div className={styles.me}>
        <div className={styles.avatar} aria-hidden="true">{name.charAt(0).toUpperCase()}</div>
        <div>
          <p className={styles.name}>{name}</p>
          <p className={styles.sub}>{detail}</p>
        </div>
        <div className={styles.meActions} ref={button}>
          {offline && <Button onClick={() => session.refresh(true)}>{t('uc.cloud.tryAgain')}</Button>}
          {!asking && <Button onClick={() => setAsking(true)}>{t('uc.signOut')}</Button>}
        </div>
      </div>
      {asking && (
        <SignOutConfirm
          session={session}
          hasOthers={devices === null || devices.some((d) => !d.current)}
          onDone={(next) => { setAsking(false); signIn.adopt(next); }}
          onCancel={close}
          onDevicesChanged={onDevicesChanged}
        />
      )}
    </>
  );
}

function SignOutConfirm({ session, hasOthers, onDone, onCancel, onDevicesChanged }: {
  session: CloudSession;
  /** False only when the account's list was read and holds no other device. */
  hasOthers: boolean;
  onDone: (status: CloudSession['status']) => void;
  onCancel: () => void;
  onDevicesChanged: () => void;
}) {
  const t = useT();
  const [everyone, setEveryone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const binding = session.status.connection;
  useEffect(() => { root.current?.querySelector('button')?.focus(); }, []);

  const signOut = async () => {
    if (binding === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      // The others first: once this computer is out, nothing here can sign them out.
      if (everyone) {
        // As they are now: one may have signed in since this page read the list.
        const { devices, unread } = await cloudApi.accountDevices();
        if (unread > 0) throw new Error(t('uc.signOut.othersUnread'));
        const others = devices.filter((d) => !d.current);
        const results = await Promise.allSettled(others.map((d) => endOnAccount(d.id, binding)));
        const failed = results.filter((r) => r.status === 'rejected').length;
        if (failed > 0) {
          onDevicesChanged();
          setError(t(failed === 1 ? 'uc.signOut.othersFailed.one' : 'uc.signOut.othersFailed', { count: failed }));
          setBusy(false);
          return;
        }
      }
      const { status, signedOut } = await cloudApi.signOut(binding);
      showToast(t(signedOut ? 'uc.signOut.done' : 'uc.signOut.localOnly'), signedOut ? 'success' : 'warning', signedOut ? 3000 : 10_000);
      onDone(status);
    } catch (err) {
      setError(reason(err));
      setBusy(false);
      session.refresh();
    }
  };

  return (
    <div
      className={styles.ask} role="group" aria-label={t('uc.signOut.title')} ref={root}
      onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onCancel(); } }}
    >
      <p className={styles.title}>{t('uc.signOut.title')}</p>
      <p className={styles.sub}>{t('uc.signOut.body')}</p>
      {hasOthers && (
        <label className={styles.check}>
          <input type="checkbox" checked={everyone} disabled={busy} onChange={(e) => setEveryone(e.currentTarget.checked)} />
          <span>{t('uc.signOut.others')}</span>
        </label>
      )}
      {everyone && <p className={styles.sub}>{t('uc.signOut.others.hint')}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.meActions}>
        <Button disabled={busy} onClick={onCancel}>{t('uc.cancel')}</Button>
        <Button variant="danger" disabled={busy} onClick={() => void signOut()}>
          {t(busy ? 'uc.signOut.working' : 'uc.signOut.confirm')}
        </Button>
      </div>
    </div>
  );
}
