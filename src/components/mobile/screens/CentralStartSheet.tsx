/**
 * CentralStartSheet — which agent runs a new central session (Dec 24 2026, from the Central sessions page), and
 * CentralStartButton, the ＋ on the Sessions list's Central group (Dec 29 2026), which starts a Global from it. Agenda
 * runs Claude only, so it starts without asking. Both need Full control, as the page does.
 */
import { useEffect, useState } from 'react';
import { ListRow, ListSection, Sheet } from '../kit';
import { PlusIcon } from '../phoneIcons';
import { showToast } from '@/components/ui/ToastContainer';
import { requireFullControl, useFullControlStore } from '@/stores/fullControlStore';
import { readCentrals, startCentral, type CentralCli } from '@/lib/macSettings';
import type { BuiltinSeatId } from '@/types/central';
import { CENTRAL_CLIS, CENTRAL_SEATS, centralErrorText } from '@/lib/chat/centralSeats';
import styles from '@/styles/modules/mobile/AccountsPage.module.css';
import roomStyles from '@/styles/modules/mobile/SessionRooms.module.css';

const FIT = ['fit'] as const;

export default function CentralStartSheet({ seat, another, onStarted, onClose }: {
  seat: BuiltinSeatId; another: boolean; onStarted: () => void; onClose: () => void;
}) {
  const [busy, setBusy] = useState<CentralCli | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = async (cli: CentralCli) => {
    if (busy) return;
    setBusy(cli);
    setError(null);
    try {
      await startCentral(seat, cli, another);
      onStarted();
    } catch (e) {
      setError(centralErrorText(e));
      setBusy(null);
    }
  };
  const title = CENTRAL_SEATS.find((s) => s.seat === seat)?.title ?? '';
  return (
    <Sheet open onClose={onClose} title={another ? 'Start another Global' : `Start ${title}`} detents={FIT}>
      {error && <p className={styles.problem} role="alert">{error}</p>}
      <ListSection header="Agent" footer={seat === 'agenda' ? undefined : 'Every phone paired with your Mac can use it, and it can read sessions you haven’t shared.'}>
        {CENTRAL_CLIS.filter((c) => seat !== 'agenda' || c.cli === 'claude').map((c) => (
          <ListRow
            key={c.cli} title={c.label} value={busy === c.cli ? 'Starting…' : undefined}
            disabledReason={busy && busy !== c.cli ? 'Another is starting.' : undefined} onClick={() => void start(c.cli)}
          />
        ))}
      </ListSection>
    </Sheet>
  );
}

/** Whether this phone may start a central: the Mac allows it Full control (locked: it unlocks on the tap). */
export function useMayStartCentral(): boolean {
  const view = useFullControlStore((s) => s.view);
  const refresh = useFullControlStore((s) => s.refresh);
  useEffect(() => { if (view === 'unknown') void refresh(); }, [view, refresh]);
  return view === 'open' || view === 'free' || view === 'locked';
}

/** Drawn only for a phone the Mac allows Full control; one that is locked is asked to unlock on the tap. */
export function CentralStartButton() {
  const mayStart = useMayStartCentral();
  const [another, setAnother] = useState<boolean | null>(null);
  const [asking, setAsking] = useState(false);
  if (!mayStart) return null;
  const ask = async () => {
    if (asking) return;
    setAsking(true);
    try {
      if (await requireFullControl('Start a Global session')) setAnother((await readCentrals()).some((c) => c.builtin === 'global'));
    } catch (e) {
      showToast(centralErrorText(e), 'error');
    } finally {
      setAsking(false);
    }
  };
  return (
    <>
      <button type="button" className={roomStyles.menuButton} onClick={() => void ask()} aria-label="Start a Global session" aria-haspopup="dialog" aria-busy={asking || undefined}>
        <PlusIcon />
      </button>
      {another !== null && (
        <CentralStartSheet
          seat="global" another={another} onClose={() => setAnother(null)}
          onStarted={() => { setAnother(null); showToast('Starting a Global session…', 'info'); }}
        />
      )}
    </>
  );
}
