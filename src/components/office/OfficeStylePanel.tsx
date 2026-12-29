/** The style menu over the 3D view. Escape or its close button puts the usual panel back. */
import { useEffect, useId, useRef } from 'react';
import { OWN_ESCAPE, useOwnEscape } from '@/hooks/useOwnEscape';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/OfficeScene.module.css';
import OfficeStylePicker from './OfficeStylePicker';

export default function OfficeStylePanel({ onClose }: { onClose: () => void }) {
  const t = useT();
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  useOwnEscape(true, onClose);
  return (
    <section ref={panel} className={styles.panel} tabIndex={-1} aria-labelledby={titleId} {...OWN_ESCAPE}>
      <header className={styles.panelHead}>
        <h2 id={titleId} className={styles.panelTitle}>{t('office.title')}</h2>
        <button type="button" className={styles.close} onClick={onClose} aria-label={t('ui.close')} title={t('ui.close')}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        </button>
      </header>
      <OfficeStylePicker titleId={titleId} />
    </section>
  );
}
