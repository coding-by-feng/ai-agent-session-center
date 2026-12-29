/** The office's own controls over the scene: the counts, the map buttons and the style menu. Free of Three.js. */
import { useCallback, useRef, useState } from 'react';
import { countKinds, nextOfKind, type OfficeKind, type OfficePerson } from '@/lib/office/people';
import { useT } from '@/stores/languageStore';
import { useOfficeViewStore } from '@/stores/officeViewStore';
import styles from '@/styles/modules/OfficeScene.module.css';

const COUNTED: readonly Exclude<OfficeKind, 'idle'>[] = ['working', 'allow', 'question', 'done'];

/** "4 Working, 1 Allow?": each goes to the next session of its kind. */
export function OfficeCounts({ people, hidden }: { people: readonly OfficePerson[]; hidden: number }) {
  const t = useT();
  const send = useOfficeViewStore((s) => s.send);
  const last = useRef<Partial<Record<OfficeKind, string>>>({});
  const counts = countKinds(people);
  const jump = (kind: OfficeKind) => {
    const sessionId = nextOfKind(people, kind, last.current[kind] ?? null);
    if (!sessionId) return;
    last.current = { ...last.current, [kind]: sessionId };
    send({ type: 'session', sessionId });
  };
  return (
    <div className={styles.counts} role="group" aria-label={t('office.counts')}>
      {COUNTED.filter((kind) => counts[kind] > 0).map((kind) => {
        const name = t(`office.kind.${kind}`);
        return (
          <button key={kind} type="button" className={styles.count} data-kind={kind} onClick={() => jump(kind)} aria-label={t('office.count.jump', { count: counts[kind], kind: name })}>
            <span className={styles.countNumber}>{counts[kind]}</span>
            <span>{name}</span>
          </button>
        );
      })}
      {hidden > 0 && <span className={styles.more}>{t('office.more', { count: hidden })}</span>}
    </div>
  );
}

const ICONS = {
  zoomIn: 'M8 3v10M3 8h10',
  zoomOut: 'M3 8h10',
  turnLeft: 'M3 4v3.5h3.5M3.4 7.3A5 5 0 1 1 3.8 11',
  turnRight: 'M13 4v3.5H9.5M12.6 7.3A5 5 0 1 0 12.2 11',
  home: 'M2.5 8.5 8 3l5.5 5.5M4.2 7.2V13h7.6V7.2',
  style: 'M10.5 2.5l3 3-6 6-3-3 6-6ZM4.5 8.5l3 3c-1 1.8-3 2.3-5 2 .9-1 .6-3.6 2-5Z',
} as const;

function MapButton({ icon, label, onClick, pressed }: { icon: keyof typeof ICONS; label: string; onClick: () => void; pressed?: boolean }) {
  return (
    <button type="button" className={styles.mapButton} onClick={onClick} aria-label={label} title={label} aria-expanded={pressed} data-map-button={icon}>
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d={ICONS[icon]} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  );
}

export function OfficeMapButtons({ styleOpen, onStyle }: { styleOpen: boolean; onStyle: () => void }) {
  const t = useT();
  const send = useOfficeViewStore((s) => s.send);
  return (
    <div className={styles.map}>
      <MapButton icon="zoomIn" label={t('office.map.zoomIn')} onClick={() => send({ type: 'zoom', factor: 1.35 })} />
      <MapButton icon="zoomOut" label={t('office.map.zoomOut')} onClick={() => send({ type: 'zoom', factor: 1 / 1.35 })} />
      <MapButton icon="turnLeft" label={t('office.map.turnLeft')} onClick={() => send({ type: 'turn', by: 1 })} />
      <MapButton icon="turnRight" label={t('office.map.turnRight')} onClick={() => send({ type: 'turn', by: -1 })} />
      <MapButton icon="home" label={t('office.map.home')} onClick={() => send({ type: 'home' })} />
      <MapButton icon="style" label={t('office.title')} onClick={onStyle} pressed={styleOpen} />
    </div>
  );
}

/** `covered`: an open session lies over the office, so the menu goes, without taking focus from that session. */
export function useStyleMenu(covered: boolean): readonly [boolean, () => void, () => void] {
  const [open, setOpen] = useState(false);
  if (covered && open) setOpen(false);
  const toggle = useCallback(() => setOpen((o) => !o), []);
  /** Closed from inside the menu: focus goes back to the button that opened it. */
  const close = useCallback(() => {
    setOpen(false);
    document.querySelector<HTMLElement>('[data-map-button="style"]')?.focus({ preventScroll: true });
  }, []);
  return [open, toggle, close];
}
