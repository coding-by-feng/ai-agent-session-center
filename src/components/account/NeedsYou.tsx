/** NeedsYou — what waits for the person, above everything else and only while it waits (Dec 28 2026). */
import Button from '@/components/ui/Button';
import type { Pairings } from '@/hooks/usePairings';
import type { RemoteComputersState } from '@/hooks/useRemoteComputers';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/UserCenter.module.css';
import settings from '@/styles/modules/Settings.module.css';
import { WaitingThere } from './AddDevice';
import { PendingDevices } from './PendingDevice';

export interface NeedsYouProps {
  pairings: Pairings;
  remotes: RemoteComputersState;
  /** Null until known. */
  password: boolean | null;
  noteConflicts: number;
  onSetPassword: () => void;
  onReviewNotes: () => void;
}

export default function NeedsYou({ pairings, remotes, password, noteConflicts, onSetPassword, onReviewNotes }: NeedsYouProps) {
  const t = useT();
  const pending = pairings.devices.some((d) => d.status === 'pending');
  if (!pending && remotes.waiting.length === 0 && password !== false && noteConflicts === 0) return null;
  return (
    <section className={settings.section}>
      <div className={styles.warns}>
        <PendingDevices pairings={pairings} />
        <WaitingThere list={remotes} />
        {password === false && (
          <div className={styles.warn}>
            <div>
              <div className={styles.title}>{t('uc.noPassword')}</div>
              <div className={styles.sub}>{t('uc.noPassword.hint')}</div>
            </div>
            <Button onClick={onSetPassword}>{t('uc.noPassword.set')}</Button>
          </div>
        )}
        {noteConflicts > 0 && (
          <div className={styles.warn}>
            <div>
              <div className={styles.title}>{t(noteConflicts === 1 ? 'uc.conflicts.one' : 'uc.conflicts', { count: noteConflicts })}</div>
              <div className={styles.sub}>{t('uc.conflicts.hint')}</div>
            </div>
            <Button onClick={onReviewNotes}>{t('uc.conflicts.review')}</Button>
          </div>
        )}
      </div>
    </section>
  );
}
