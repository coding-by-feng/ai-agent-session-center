/**
 * AgendaSuperfocus — the one task being worked on now (Dec 15 2026), above Focus:
 *
 *   ◉ SUPERFOCUS · 1h 12m                    [Superfocus mode] [Back to Focus]
 *   ┌ the task's own card, larger ┐
 *
 * Superfocus mode (this device only, agendaViewStore) hides everything else on AGENDA until Leave or Esc.
 */
import { useEffect, type ReactNode } from 'react';
import Button from '@/components/ui/Button';
import { SuperfocusIcon } from '@/components/agenda/agendaIcons';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import type { AgendaTask } from '@/types';
import { superfocusAge } from '@/lib/agendaBoard';
import styles from '@/styles/modules/Agenda.module.css';

export default function AgendaSuperfocus({ task, now, children }: { task: AgendaTask; now: Date; children: ReactNode }) {
  const mode = useAgendaViewStore((s) => s.superfocusMode);
  const setPrefs = useAgendaViewStore((s) => s.setPrefs);
  const setSuperfocus = useAgendaStore((s) => s.setSuperfocus);
  const age = superfocusAge(task.superfocusedAt, now);

  useEffect(() => {
    if (!mode) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role="dialog"], [role="menu"]')) setPrefs({ superfocusMode: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, setPrefs]);

  return (
    <section className={styles.superfocus} aria-label="Superfocus" data-mode={mode || undefined}>
      <header className={styles.superfocusHead}>
        <h2 className={styles.superfocusLabel}>
          <SuperfocusIcon />
          Superfocus
          {age && <span className={styles.superfocusAge}>· {age}</span>}
        </h2>
        <span className={styles.superfocusActions}>
          {mode ? (
            <Button variant="quiet" size="sm" onClick={() => setPrefs({ superfocusMode: false })}>Leave</Button>
          ) : (
            <>
              <Button variant="quiet" size="sm" onClick={() => setPrefs({ superfocusMode: true })}>Superfocus mode</Button>
              <Button variant="quiet" size="sm" onClick={() => void setSuperfocus(task.id, false)}>Back to Focus</Button>
            </>
          )}
        </span>
      </header>
      <div className={styles.superfocusCard}>{children}</div>
    </section>
  );
}
