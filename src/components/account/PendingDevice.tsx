/**
 * PendingDevice — a phone or computer waiting for the person's Allow, with the code it shows (AASC-15). At the top of
 * the User Center, in "Add a device" and in the header's panel: wherever the person looks, it is there to answer.
 */
import { useState } from 'react';
import Button from '@/components/ui/Button';
import { showToast } from '@/components/ui/ToastContainer';
import { pairedDeviceKind } from '@/lib/deviceKind';
import type { MessageKey } from '@/lib/i18n';
import { approvePhone, formatConfirmCode, removePhone, type PairedPhone } from '@/lib/mobilePairingApi';
import { findReplaceCandidates, type ReplaceCandidate } from '@/lib/phoneReplaceCandidates';
import type { Pairings } from '@/hooks/usePairings';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/UserCenter.module.css';
import { ago, reason } from './words';

export function kindKey(p: Pick<PairedPhone, 'label' | 'platform'>): MessageKey {
  return `uc.kind.${pairedDeviceKind(p)}`;
}

export function PendingDevices({ pairings }: { pairings: Pairings }) {
  return (
    <>
      {pairings.devices.filter((p) => p.status === 'pending').map((p) => (
        <PendingDevice key={p.id} device={p} pairings={pairings} />
      ))}
    </>
  );
}

function PendingDevice({ device, pairings }: { device: PairedPhone; pairings: Pairings }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Boxes the person changed; the others follow their default, which can change with the next read. */
  const [ticks, setTicks] = useState<Readonly<Record<string, boolean>>>({});
  const { devices, now, refresh } = pairings;
  const candidates = findReplaceCandidates(device, devices, now);
  const ticked = (c: ReplaceCandidate) => ticks[c.device.id] ?? c.preselected;

  /** `work` resolves to how many of the old pairings it was to replace are still there. */
  const answer = async (work: () => Promise<number>, done: MessageKey) => {
    setBusy(true);
    setError(null);
    try {
      const kept = await work();
      if (kept > 0) showToast(t('uc.allowed.kept', { device: device.label, count: kept }), 'warning', 8000);
      else showToast(t(done, { device: device.label }), 'info', 3000);
      await refresh();
    } catch (err) {
      setError(reason(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.warn} role="alert">
      <div>
        <div className={styles.title}>{t('uc.wants', { device: device.label })}</div>
        <div className={styles.sub}>
          {t('uc.wants.code', { kind: t(kindKey(device)) })}{' '}
          <span className={styles.code}>{device.confirmCode ? formatConfirmCode(device.confirmCode) : '—'}</span>
        </div>
        {/* A computer signs in like someone with the password: said before Allow, since it is the asker that names its kind. */}
        {device.platform === 'desktop' && <div className={styles.sub}>{t('uc.wants.computer')}</div>}
        {candidates.map((c) => (
          <label key={c.device.id} className={styles.check}>
            <input
              type="checkbox"
              checked={ticked(c)}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                setTicks((old) => ({ ...old, [c.device.id]: on }));
              }}
            />
            <span>
              {t('uc.wants.replaces', {
                device: c.device.label,
                time: c.device.lastSeenAt ? ago(t, c.device.lastSeenAt, now) : t('uc.neverSeen').toLowerCase(),
              })}
            </span>
          </label>
        ))}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
      <div className={styles.meActions}>
        <Button disabled={busy} onClick={() => void answer(() => removePhone(device.id).then(() => 0), 'uc.refused')}>{t('uc.dontAllow')}</Button>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => void answer(
            async () => (await approvePhone(device.id, candidates.filter(ticked).map((c) => c.device.id))).skipped.length, 'uc.allowed',
          )}
        >
          {t('uc.allow')}
        </Button>
      </div>
    </div>
  );
}
