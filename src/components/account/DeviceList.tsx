/**
 * DeviceList — every device this computer knows, once each: this computer, the computers it opens or could, and
 * the phones and tablets paired with it. A row unfolds to what can be done with it (Dec 28 2026).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Button from '@/components/ui/Button';
import type { Pairings } from '@/hooks/usePairings';
import { openedComputer, type DeviceRow } from '@/lib/accountDeviceList';
import { IS_LITE } from '@/lib/edition';
import { loadCloudPhones, removeReplacedPhones, removeUnlinkedCloudPhones } from '@/lib/mobilePairingApi';
import { loadPeerLevels, type PeerComputer } from '@/lib/peerControlApi';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/UserCenter.module.css';
import type { RemoteAccessView } from '@/types/remoteAccess';
import DeviceDetails from './DeviceDetails';
import { deviceLine } from './deviceWordsFor';
import { Chevron, DeviceIcon } from './icons';
import { Group } from './parts';
import type { UserCenterDevices } from './useUserCenterDevices';
import { ago, reason } from './words';

/** Each check lists the account's devices, so it is asked rarely. */
const CLOUD_POLL_MS = 60_000;

export interface DeviceListProps {
  devices: UserCenterDevices;
  pairings: Pairings;
  remoteAccess: RemoteAccessView | null;
  signedIn: boolean;
  /** Null while a search shows the whole User Center: there is no page to open over it. */
  onAdd: (() => void) | null;
}

/** What each paired computer may do here. Full only: Lite has nothing that reads them. */
function usePeerLevels(rows: readonly DeviceRow[]): { levels: ReadonlyMap<string, PeerComputer>; refresh: () => void } {
  const [levels, setLevels] = useState<ReadonlyMap<string, PeerComputer>>(() => new Map());
  const ids = rows.flatMap((row) => (row.kind === 'computer' && row.paired ? [row.paired.id] : [])).join(' ');
  const refresh = useCallback(() => {
    void loadPeerLevels().then((next) => { if (next) setLevels(next); });
  }, []);
  useEffect(() => {
    if (!IS_LITE && ids !== '') refresh();
  }, [ids, refresh]);
  return { levels, refresh };
}

export default function DeviceList({ devices, pairings, remoteAccess, signedIn, onAdd }: DeviceListProps) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(null);
  const { rows, connecting, errors, canOpen, remotes, account } = devices;
  const { levels, refresh: refreshLevels } = usePeerLevels(rows);
  /** What a removal couldn't end. Said here, because the row itself may be gone by then. */
  const [left, setLeft] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);

  const removed = (key: string) => {
    setOpen(null);
    const index = rows.findIndex((row) => row.key === key);
    // The row that took its place, else the one before: a removed row must not drop focus to the page.
    requestAnimationFrame(() => {
      const buttons = list.current?.querySelectorAll<HTMLButtonElement>('[data-device-row]');
      if (buttons && buttons.length > 0) buttons[Math.min(Math.max(index - 1, 0), buttons.length - 1)].focus();
    });
  };

  return (
    <Group title={t('uc.devices')} action={onAdd && <Button data-page="add" onClick={onAdd}>+ {t('uc.add')}</Button>}>
      <ul className={styles.box} ref={list}>
        {rows.map((row) => {
          const line = deviceLine(t, row, { checks: remotes.checks, connecting: connecting.has(row.key), canOpen, now: pairings.now });
          const computer = openedComputer(row);
          const canUnfold = !row.here && row.presence === null;
          const unfolded = open === row.key;
          const detailsId = `device-${row.key}`;
          const act = () => {
            if (line.action === 'connect') void devices.connect(row);
            else if (computer) void devices.openComputer(row, computer.id);
          };
          return (
            <li key={row.key} className={styles.item}>
              <div className={[styles.row, canUnfold && styles.canOpen, unfolded && styles.open].filter(Boolean).join(' ')}>
                <DeviceIcon kind={row.kind} name={row.name} />
                <div className={styles.rowText}>
                  <div className={styles.title}>
                    {canUnfold ? (
                      <button
                        type="button" className={styles.expand} data-device-row=""
                        aria-expanded={unfolded} aria-controls={unfolded ? detailsId : undefined}
                        onClick={() => setOpen(unfolded ? null : row.key)}
                      >
                        {row.name}
                      </button>
                    ) : row.name}
                  </div>
                  <div className={styles.sub}>{line.online && <span className={styles.dot} />}{line.text}</div>
                  {errors[row.key] && <p className={styles.error} role="alert">{errors[row.key]}</p>}
                </div>
                {line.action ? (
                  <Button
                    className={styles.rowAction}
                    aria-busy={connecting.has(row.key)}
                    aria-label={t(line.action === 'connect' ? 'uc.connectNamed' : 'uc.openNamed', { device: row.name })}
                    onClick={act}
                  >
                    {t(line.action === 'connect' ? 'uc.connect' : 'uc.open')}
                  </Button>
                ) : <span />}
                {canUnfold ? <Chevron to={unfolded ? 'up' : 'down'} className={styles.chevron} /> : <span />}
              </div>
              {unfolded && canUnfold && (
                <DeviceDetails
                  id={detailsId}
                  row={row}
                  pairings={pairings}
                  peer={row.paired ? levels.get(row.paired.id) ?? null : null}
                  onPeerChanged={refreshLevels}
                  check={computer ? remotes.checks[computer.id] : undefined}
                  reach={remoteAccess?.phones.find((p) => p.id === row.paired?.id) ?? null}
                  signedIn={signedIn}
                  rename={(name) => devices.rename(row, name)}
                  remove={async () => {
                    setLeft(null);
                    const why = await devices.remove(row);
                    if (why !== null) setLeft(t('uc.remove.left', { device: row.name, reason: why }));
                    return why === null;
                  }}
                  onRemoved={() => removed(row.key)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {left && <p className={styles.error} role="alert">{left}</p>}
      {rows.length <= 1 && pairings.state !== null && <p className={styles.sub}>{t('uc.none')}</p>}
      {signedIn && account.problem !== null && (
        <Notice text={t(account.problem === 'needs-sign-in' ? 'uc.account.needsSignIn' : 'uc.account.failed')}
          action={account.problem === 'failed' ? { label: t('uc.cloud.tryAgain'), run: account.refresh } : null} />
      )}
      {(pairings.error ?? remotes.loadError) !== null && (
        <Notice text={t('uc.devices.failed', { reason: pairings.error ?? remotes.loadError ?? '' })} action={null} />
      )}
      <Leftovers pairings={pairings} signedIn={signedIn} />
      <PushLine pairings={pairings} />
    </Group>
  );
}

function Notice({ text, action }: { text: string; action: { label: string; run: () => void } | null }) {
  return (
    <div className={styles.line} role="status">
      <span className={styles.sub}>{text}</span>
      {action ? <Button onClick={action.run}>{action.label}</Button> : null}
    </div>
  );
}

/** Pairings a newer one replaced, and phones the cloud still holds for no phone here: one line each, one button. */
function Leftovers({ pairings, signedIn }: { pairings: Pairings; signedIn: boolean }) {
  const t = useT();
  const [unlinked, setUnlinked] = useState(0);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { replaced, devices, refresh } = pairings;
  useEffect(() => {
    if (!signedIn) return undefined;
    const controller = new AbortController();
    const read = () => {
      loadCloudPhones(controller.signal).then(
        (next) => { if (!controller.signal.aborted) setUnlinked(next.cloud ? next.unlinked : 0); },
        () => {},
      );
    };
    read();
    const timer = setInterval(read, CLOUD_POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [signedIn]);

  const clean = async (work: () => Promise<{ done: number; left: number }>) => {
    setBusy(true);
    try {
      const { done, left } = await work();
      setSaid(left > 0 ? t('uc.cleanedSome', { count: done, left }) : t('uc.cleaned', { count: done }));
      await refresh();
    } catch (err) {
      setSaid(reason(err));
    } finally {
      setBusy(false);
    }
  };
  const names = devices.filter((d) => replaced.includes(d.id)).map((d) => d.label).join(', ');
  const count = signedIn ? unlinked : 0;
  return (
    <>
      {replaced.length > 0 && (
        <CleanUp
          text={t(replaced.length === 1 ? 'uc.replaced.one' : 'uc.replaced', { count: replaced.length, names })}
          busy={busy}
          run={() => void clean(async () => {
            const { removed, kept } = await removeReplacedPhones(replaced);
            return { done: removed, left: kept };
          })}
        />
      )}
      {count > 0 && (
        <CleanUp
          text={t(count === 1 ? 'uc.unlinked.one' : 'uc.unlinked', { count })}
          busy={busy}
          run={() => void clean(async () => {
            const { removed, failed } = await removeUnlinkedCloudPhones();
            setUnlinked(failed);
            return { done: removed, left: failed };
          })}
        />
      )}
      {said && <p className={styles.sub} role="status">{said}</p>}
    </>
  );
}

/** One line and its button, which asks before it removes anything. */
function CleanUp({ text, busy, run }: { text: string; busy: boolean; run: () => void }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState(false);
  return (
    <div className={styles.line}>
      <span className={styles.sub}>{text}</span>
      {asking ? (
        <div className={styles.meActions}>
          <Button autoFocus disabled={busy} onClick={() => setAsking(false)}>{t('uc.cancel')}</Button>
          <Button variant="danger" disabled={busy} onClick={() => { setAsking(false); run(); }}>{t('uc.remove.confirm')}</Button>
        </div>
      ) : <Button autoFocus={asked} disabled={busy} onClick={() => { setAsked(true); setAsking(true); }}>{t('uc.cleanUp')}</Button>}
    </div>
  );
}

/** What became of the last phone notification, once there is a phone to get one. */
function PushLine({ pairings }: { pairings: Pairings }) {
  const t = useT();
  const push = pairings.state?.pushStatus ?? null;
  const hasPhone = pairings.devices.some((d) => d.status === 'active' && d.platform !== 'desktop');
  if (push === null || !hasPhone) return null;
  return (
    <p className={styles.sub} title={t('uc.push.rule')}>
      {t('uc.push')}: {t(`uc.push.${push.state}`, { time: ago(t, push.at, pairings.now) })}
    </p>
  );
}
