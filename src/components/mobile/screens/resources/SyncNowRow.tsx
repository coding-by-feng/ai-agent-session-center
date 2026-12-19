/**
 * SyncNowRow — one line over the phone Library (Dec 19 2026, plan D13): the Mac's RESOURCES Cloud sync and
 * a Sync now for what this phone may see. Hidden when the Mac isn't connected to AASC Cloud, or is too old.
 *
 *   ☁ 3 to sync · 1 needs your Mac              [ Sync now ]
 */
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../kit';
import { fetchPhoneSyncSummary, runPhoneSyncNow, type PhoneSyncSummary } from '@/lib/chat/phoneSyncNow';
import { showToast } from '@/components/ui/ToastContainer';
import { plural } from '@/lib/chat/chatFormat';

const waitsOnMac = (n: number): string => `${plural(n, 'item')} ${n === 1 ? 'needs' : 'need'} your Mac`;
import styles from '@/styles/modules/mobile/Resources.module.css';

function words(s: PhoneSyncSummary): string {
  if (s.problem) return s.problem;
  const parts = [s.waiting > 0 ? `${s.waiting} to sync` : 'Up to date'];
  if (s.needsDesktop > 0) parts.push(`${s.needsDesktop} ${s.needsDesktop === 1 ? 'needs' : 'need'} your Mac`);
  return parts.join(' · ');
}

export default function SyncNowRow() {
  const [summary, setSummary] = useState<PhoneSyncSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSummary(await fetchPhoneSyncSummary());
    } catch {
      setSummary(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!summary?.connected || !summary.binding) return null;
  const binding = summary.binding;

  const sync = async () => {
    setBusy(true);
    try {
      const result = await runPhoneSyncNow(binding);
      const left = result.skipped.length;
      showToast(
        result.jobs.length > 0 ? `Syncing on your Mac${left ? ` · ${waitsOnMac(left)}` : ''}` : left ? waitsOnMac(left) : 'Already up to date',
        'success',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Sync failed', 'error');
    } finally {
      setBusy(false);
      void load();
    }
  };

  return (
    <div className={styles.syncRow}>
      <span className={styles.syncWords} role="status">☁ {words(summary)}</span>
      {summary.waiting > 0 && (
        <Button small onClick={() => void sync()} loading={busy} loadingLabel="Syncing">
          Sync now
        </Button>
      )}
    </div>
  );
}
