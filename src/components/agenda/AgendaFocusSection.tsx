/** The Focus section: focused tasks above the toolbar, where no filter reaches them. */
import Button from '@/components/ui/Button';
import SectionHeader from '@/components/ui/SectionHeader';
import { FocusIcon } from '@/components/agenda/agendaIcons';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import type { ReactNode } from 'react';
import styles from '@/styles/modules/Agenda.module.css';

const REGION_ID = 'agenda-focus-list';

export default function AgendaFocusSection({ count, children }: { count: number; children: ReactNode }) {
  const collapsed = useAgendaViewStore((s) => s.focusCollapsed);
  const setPrefs = useAgendaViewStore((s) => s.setPrefs);
  const exitFocus = useAgendaStore((s) => s.exitFocus);

  return (
    <section className={styles.focus} aria-label="Focus">
      <SectionHeader
        level={2}
        label={<span className={styles.focusLabel}><FocusIcon filled />Focus</span>}
        count={count}
        countLabel={count === 1 ? '1 task' : `${count} tasks`}
        collapsed={collapsed}
        onToggle={() => setPrefs({ focusCollapsed: !collapsed })}
        controls={collapsed ? undefined : REGION_ID}
        aside={(
          <Button
            variant="quiet"
            size="sm"
            onClick={() => {
              document.querySelector<HTMLElement>('[data-agenda-add]')?.focus();
              void exitFocus();
            }}
          >
            Exit focus
          </Button>
        )}
      />
      {!collapsed && <div id={REGION_ID} className={styles.focusBody}>{children}</div>}
    </section>
  );
}
