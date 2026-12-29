/** Choosing the 3D office's look: 13 small pictures, day or evening, and the festival switch. In the 3D view and Settings. */
import { useState } from 'react';
import { OFFICE_TIMES } from '@/lib/office/daylight';
import { festivalStyleOn } from '@/lib/office/festivals';
import { OFFICE_STYLE_IDS, officeStylePicture } from '@/lib/office/styles';
import { useT } from '@/stores/languageStore';
import { useSettingsStore } from '@/stores/settingsStore';
import styles from '@/styles/modules/OfficeStylePicker.module.css';

export default function OfficeStylePicker({ titleId }: { titleId?: string }) {
  const t = useT();
  const officeStyle = useSettingsStore((s) => s.officeStyle);
  const officeTime = useSettingsStore((s) => s.officeTime);
  const festivals = useSettingsStore((s) => s.officeFestivals);
  const setStyle = useSettingsStore((s) => s.setOfficeStyle);
  const setTime = useSettingsStore((s) => s.setOfficeTime);
  const setFestivals = useSettingsStore((s) => s.setOfficeFestivals);
  const [today] = useState(() => new Date());
  const festival = festivals ? festivalStyleOn(today) : null;

  return (
    <div className={styles.picker}>
      <div className={styles.times} role="group" aria-label={t('office.time')}>
        {OFFICE_TIMES.map((time) => (
          <button key={time} type="button" className={styles.time} aria-pressed={officeTime === time} onClick={() => setTime(time)}>{t(`office.time.${time}`)}</button>
        ))}
      </div>
      <div className={styles.grid} role="group" aria-labelledby={titleId} aria-label={titleId ? undefined : t('office.title')}>
        {OFFICE_STYLE_IDS.map((id) => (
          <button key={id} type="button" className={styles.style} aria-pressed={officeStyle === id} onClick={() => setStyle(id)}>
            <img className={styles.picture} src={officeStylePicture(id)} alt="" width={160} height={120} loading="lazy" draggable={false} />
            <span className={styles.styleName}>{t(`office.style.${id}`)}</span>
          </button>
        ))}
      </div>
      <label className={styles.festivals}>
        <input type="checkbox" role="switch" className={styles.switch} checked={festivals} onChange={(e) => setFestivals(e.target.checked)} />
        <span>{t('office.festivals')}</span>
      </label>
      {festival && <p className={styles.note}>{t('office.festivals.now', { name: t(`office.style.${festival}`) })}</p>}
    </div>
  );
}
