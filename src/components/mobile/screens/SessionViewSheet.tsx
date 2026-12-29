/**
 * SessionViewSheet — the Sessions list's View button (Dec 25 2026; it was the "Group sessions by" sheet):
 *
 *   Look              (Card) (List)
 *   Group by          (Room) (Project) (Status) (Recent)
 *   Card effects  (on)          (Dec 29 2026, lib/cardEffect.ts: this phone's switch for the whole list)
 *   Arrange sessions ›
 *   Status colours    (✓) Finished  (!) Waiting for approval  …
 *
 * Every choice shows on the list behind at once, so the sheet stays open; only Arrange, which needs the list, closes it.
 * The rooms and projects shown are chips on the list itself since Dec 29 2026 (SessionTagRows).
 */
import { ListRow, ListSection, Sheet, StatusRing } from '../kit';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { usePhoneListViewStore, type PhoneListLook } from '@/stores/phoneListViewStore';
import { GROUP_BY_OPTIONS, type SessionsGroupBy } from '@/lib/chat/sessionsModel';
import { STATUS_LEGEND } from '@/lib/sessionStatusStyle';
import styles from '@/styles/modules/mobile/SessionView.module.css';

const FIT = ['fit'] as const;
const LOOKS: ReadonlyArray<{ value: PhoneListLook; label: string }> = [{ value: 'card', label: 'Card' }, { value: 'list', label: 'List' }];
/** The desktop legend's statuses, in the phone's own words; an ended session is never in this list. */
const LEGEND = STATUS_LEGEND.filter((l) => l.status !== 'ended');

export interface SessionViewSheetProps {
  open: boolean;
  onClose: () => void;
  groupBy: SessionsGroupBy;
  onGroupBy: (next: SessionsGroupBy) => void;
}

export default function SessionViewSheet({ open, onClose, groupBy, onGroupBy }: SessionViewSheetProps) {
  const { look, setLook, setArranging } = usePhoneListViewStore();
  const effectsOn = useCardEffectStore((s) => s.on);
  const setEffectsOn = useCardEffectStore((s) => s.setOn);

  return (
    <Sheet open={open} onClose={onClose} title="View" detents={FIT} testId="session-view-sheet">
      <div className={styles.choices}>
        <div role="group" aria-label="Look">
          <h3 className={styles.heading}>Look</h3>
          <div className={styles.pills}>
            {LOOKS.map((l) => (
              <button key={l.value} type="button" className={styles.pill} aria-pressed={look === l.value} onClick={() => setLook(l.value)}>{l.label}</button>
            ))}
          </div>
        </div>
        <div role="group" aria-label="Group by">
          <h3 className={styles.heading}>Group by</h3>
          <div className={styles.pills}>
            {GROUP_BY_OPTIONS.map((g) => (
              <button key={g.value} type="button" className={styles.pill} aria-pressed={groupBy === g.value} onClick={() => onGroupBy(g.value)}>{g.label}</button>
            ))}
          </div>
        </div>
      </div>
      <ListSection label="List">
        <ListRow
          title="Card effects"
          subtitle="Sessions shake and glow when they need you or finish"
          toggle={{ checked: effectsOn, onChange: setEffectsOn }}
        />
        <ListRow
          title="Arrange sessions"
          chevron={groupBy === 'room'}
          disabledReason={groupBy === 'room' ? undefined : 'Group by Room first.'}
          onClick={() => {
            setArranging(true);
            onClose();
          }}
        />
      </ListSection>
      <div className={styles.choices}>
        <h3 className={styles.heading}>Status colours</h3>
        <ul className={styles.legend}>
          {LEGEND.map((l) => <li key={l.status}><StatusRing status={l.status} size="small" withLabel /></li>)}
        </ul>
      </div>
    </Sheet>
  );
}
