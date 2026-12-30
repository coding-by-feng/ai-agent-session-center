/** While a robot is carried: a pad per purpose. Letting go on one makes that room with the session in it (useCarry finds the pad under the pointer). */
import { OWN_ESCAPE } from '@/hooks/useOwnEscape';
import type { Drop } from '@/lib/office/carry';
import { PURPOSE_ICONS, ROOM_PURPOSES } from '@/lib/roomPurpose';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/NewRoomPads.module.css';

export default function NewRoomPads({ drop }: { drop: Drop }) {
  const t = useT();
  const over = drop.type === 'new' ? drop.purpose ?? 'plain' : null;
  return (
    <div className={styles.pads} role="group" aria-label={t('office.carry.new')} {...OWN_ESCAPE}>
      <p className={styles.title}>{t('office.carry.new')}</p>
      <div className={styles.row}>
        {([...ROOM_PURPOSES, 'plain'] as const).map((pad) => (
          <div key={pad} className={styles.pad} data-room-pad={pad} data-over={over === pad ? 'yes' : undefined}>
            <span aria-hidden="true">{pad === 'plain' ? '＋' : PURPOSE_ICONS[pad]}</span>
            <span>{t(`office.purpose.${pad}`)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
