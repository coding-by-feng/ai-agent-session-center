/** What a room is for, as small buttons: for a new room in the Rooms panel, and to change one's purpose later. */
import { PURPOSE_ICONS, ROOM_PURPOSES, type RoomPurpose } from '@/lib/roomPurpose';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/PurposePicker.module.css';

interface PurposePickerProps { /** The room's purpose now, null for a plain room; absent for a room not made yet. */ value?: RoomPurpose | null; onPick: (purpose: RoomPurpose | null) => void }

export default function PurposePicker({ value, onPick }: PurposePickerProps) {
  const t = useT();
  return (
    <div className={styles.picker} role="group" aria-label={t('office.purpose')}>
      {[...ROOM_PURPOSES, null].map((purpose) => (
        <button key={purpose ?? 'plain'} type="button" className={styles.option} aria-pressed={value === undefined ? undefined : value === purpose} onClick={() => onPick(purpose)}>
          <span aria-hidden="true">{purpose ? PURPOSE_ICONS[purpose] : '\u25C7'}</span>
          <span>{t(`office.purpose.${purpose ?? 'plain'}`)}</span>
        </button>
      ))}
    </div>
  );
}
