/**
 * AddDevice — every way a device gets in, on one page: a code for a phone, a tablet or a computer that opens this
 * one, a pasted link for a computer to open from here, and XClaude's sign-in for a server there (Dec 28 2026; "Pair a phone or computer" and "Add a
 * computer by link" were two buttons on two tabs). In Settings and in the header's panel.
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import Button from '@/components/ui/Button';
import Field from '@/components/ui/Field';
import TextArea from '@/components/ui/TextArea';
import type { Pairings } from '@/hooks/usePairings';
import type { RemoteComputersState } from '@/hooks/useRemoteComputers';
import {
  formatConfirmCode, formatPairingCode, loadPairingAddresses, PAIRING_ADDRESS_KINDS, startPhonePairing,
  type PairingAddresses, type PairingAddressKind, type PhonePairing,
} from '@/lib/mobilePairingApi';
import { chosenAddresses, readPairingChoice, savePairingChoice } from '@/lib/pairingAddressChoice';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/UserCenter.module.css';
import type { RemoteComputersAPI } from '@/types/electron';
import { Group } from './parts';
import { XClaudeSignInCard } from '@/components/layout/XClaudeDevices';
import { PendingDevices } from './PendingDevice';
import { reason } from './words';

const PairingCode = lazy(() => import('./PairingCode'));

const COPIED_MS = 2000;

export interface AddDeviceProps {
  pairings: Pairings;
  signedIn: boolean;
  /** Null in a browser: only the desktop app opens other computers. */
  remotes: { api: RemoteComputersAPI; list: RemoteComputersState } | null;
}

export default function AddDevice({ pairings, signedIn, remotes }: AddDeviceProps) {
  const t = useT();
  return (
    <>
      <PendingDevices pairings={pairings} />
      <Group title={t('uc.add.phone')}><CodeCard pairings={pairings} signedIn={signedIn} /></Group>
      {remotes && <Group title={t('uc.add.computer')}><LinkCard {...remotes} /></Group>}
      {remotes?.api.xclaude && <Group title={t('uc.add.xclaude')}><XClaudeSignInCard request={remotes.api.xclaude} /></Group>}
    </>
  );
}

function CodeCard({ pairings, signedIn }: { pairings: Pairings; signedIn: boolean }) {
  const t = useT();
  const [addresses, setAddresses] = useState<PairingAddresses | null>(null);
  const [choice, setChoice] = useState<readonly PairingAddressKind[]>(readPairingChoice);
  const [pairing, setPairing] = useState<PhonePairing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  /** The devices there were when the code was made: one more means it was used. */
  const before = useRef<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const controller = new AbortController();
    loadPairingAddresses(controller.signal).then(
      (next) => { if (!controller.signal.aborted) setAddresses(next); },
      () => {},
    );
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!pairing) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pairing]);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const used = pairing !== null && pairings.devices.some((d) => !before.current.has(d.id));
  const left = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;
  const live = pairing !== null && left > 0 && !used ? pairing : null;
  const chosen = addresses ? chosenAddresses(choice, addresses) : [];
  const available = addresses ? PAIRING_ADDRESS_KINDS.filter((kind) => addresses[kind] !== null) : [];

  if (pairings.state && !pairings.state.pairingOffered) return <p className={styles.sub}>{t('uc.add.off')}</p>;

  const show = async () => {
    setBusy(true);
    setError(null);
    before.current = new Set(pairings.devices.map((d) => d.id));
    try {
      const next = await startPhonePairing(addresses ? chosen : undefined);
      setNow(Date.now());
      setPairing(next);
    } catch (err) {
      setError(reason(err));
    } finally {
      setBusy(false);
    }
  };
  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setError(t('uc.add.copyFailed'));
    }
  };
  const toggle = (kind: PairingAddressKind, on: boolean) => {
    const next = PAIRING_ADDRESS_KINDS.filter((k) => (k === kind ? on : choice.includes(k)));
    savePairingChoice(next);
    setChoice(next);
  };

  return (
    <div className={styles.ask}>
      <p className={styles.sub}>{t('uc.add.phone.hint')}{signedIn ? ` ${t('uc.add.account')}` : ''}</p>
      {live ? (
        <div className={styles.pair}>
          <Suspense fallback={<div className={styles.qr} />}><PairingCode link={live.link} /></Suspense>
          <div className={styles.pairText}>
            <span className={styles.sub}>{t('uc.add.scan')}</span>
            <span className={styles.pairCode}>{formatPairingCode(live.code)}</span>
            <span className={styles.sub}>{t('uc.add.expires', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` })}</span>
            <div className={styles.meActions}>
              <Button onClick={() => void copy(live.link)}>{t(copied ? 'uc.add.copied' : 'uc.add.copy')}</Button>
              <Button variant="quiet" onClick={() => setPairing(null)}>{t('uc.cancel')}</Button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {available.length > 0 && (
            <div role="group" aria-label={t('uc.add.addresses')}>
              <span className={styles.sub}>{t('uc.add.addresses')}</span>
              <div className={styles.checks}>
                {available.map((kind) => (
                  <label key={kind} className={styles.check}>
                    <input type="checkbox" checked={chosen.includes(kind)} onChange={(e) => toggle(kind, e.currentTarget.checked)} />
                    <span>{t(`uc.address.${kind}`)} · {addresses?.[kind]}</span>
                  </label>
                ))}
              </div>
              {chosen.includes('public') && <p className={styles.sub}>{t('uc.add.publicWarning')}</p>}
              {chosen.length > 0 && !chosen.includes('lan') && !chosen.includes('tailnet') && <p className={styles.sub}>{t('uc.add.noPhones')}</p>}
            </div>
          )}
          <div className={styles.meActions}>
            <Button variant="primary" disabled={busy} onClick={() => void show()}>{t(busy ? 'uc.add.starting' : 'uc.add.show')}</Button>
          </div>
        </>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  );
}

function LinkCard({ api, list }: { api: RemoteComputersAPI; list: RemoteComputersState }) {
  const t = useT();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    const trimmed = link.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.add(trimmed);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setLink('');
      list.added(res.data);
    } catch (err) {
      setError(reason(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <WaitingThere list={list} />
      <form className={styles.ask} onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <p className={styles.sub}>{t('uc.add.computer.hint')}</p>
        <Field label={t('uc.add.link')} className={styles.stacked}>
          <TextArea
            value={link} rows={2} placeholder="https://aasc.work/pair#…" spellCheck={false}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void add(); } }}
          />
        </Field>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.meActions}>
          <Button type="submit" variant="primary" disabled={busy || !link.trim()}>{t(busy ? 'uc.add.linkAdding' : 'uc.add.linkAdd')}</Button>
        </div>
      </form>
    </>
  );
}

/** A computer this one asked to open, waiting for Allow over there. Also at the top of the User Center. */
export function WaitingThere({ list }: { list: RemoteComputersState }) {
  const t = useT();
  return (
    <>
      {list.waiting.map((w) => (
        <div key={w.id} className={styles.warn} role="status">
          <div>
            <div className={styles.title}>{t(w.code ? 'uc.add.pressCode' : 'uc.add.press', { device: w.name })}{' '}
              {w.code && <span className={styles.code}>{formatConfirmCode(w.code)}</span>}
            </div>
            {w.gaveUp && <div className={styles.sub}>{t('uc.add.gaveUp')}</div>}
          </div>
          <Button variant="quiet" onClick={() => list.dismissWaiting(w.id)}>{t('uc.add.dismiss')}</Button>
        </div>
      ))}
    </>
  );
}
