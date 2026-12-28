/** The User Center's repeated pieces: a titled group, a setting's line, a switch, a page's Back. */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import Button from '@/components/ui/Button';
import { useT } from '@/stores/languageStore';
import settings from '@/styles/modules/Settings.module.css';
import styles from '@/styles/modules/UserCenter.module.css';
import { Chevron } from './icons';

/** `settings.section` is what the Settings search shows and hides. */
export function Group({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className={settings.section} aria-labelledby={id}>
      <div className={styles.head}>
        <h4 id={id}>{title}</h4>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Line({ title, detail, detailId, children, under }: {
  title: ReactNode;
  detail?: ReactNode;
  detailId?: string;
  /** The line's one control. */
  children?: ReactNode;
  /** What it opened, in the same line's box. */
  under?: ReactNode;
}) {
  const line = (
    <div className={styles.line}>
      <div>
        <div className={styles.title}>{title}</div>
        {detail && <div id={detailId} className={styles.sub}>{detail}</div>}
      </div>
      {children}
    </div>
  );
  return under ? <div className={styles.lineGroup}>{line}<div className={styles.under}>{under}</div></div> : line;
}

/** A line with a switch. While a change is saved it holds still but keeps focus: `disabled` would drop it. */
export function SwitchLine({ title, detail, checked, disabled = false, busy = false, onChange, under }: {
  title: string;
  detail?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  onChange: (on: boolean) => void;
  under?: ReactNode;
}) {
  const detailId = useId();
  return (
    <Line title={title} detail={detail} detailId={detailId} under={under}>
      <input
        type="checkbox"
        role="switch"
        className={styles.switch}
        aria-label={title}
        aria-describedby={detail ? detailId : undefined}
        aria-busy={busy}
        checked={checked}
        disabled={disabled}
        onChange={(e) => { if (!busy) onChange(e.currentTarget.checked); }}
      />
    </Line>
  );
}

/** A page's first line. Focus goes to Back when the page opens, so the keyboard is where the eye is. */
export function PageHead({ title, onBack, backLabel }: { title: string; onBack: () => void; backLabel?: string }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector('button')?.focus(); }, []);
  return (
    <div className={styles.back} ref={ref}>
      <Button variant="quiet" icon={<Chevron to="left" />} onClick={onBack}>{backLabel ?? t('uc.back')}</Button>
      <h3 className={styles.name}>{title}</h3>
    </div>
  );
}
