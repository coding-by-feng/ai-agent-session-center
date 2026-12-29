/**
 * AgendaPanelButton — the session panel's Agenda button (Dec 5 2026), first of the panel's own buttons on its
 * buttons (PanelButtons: Agenda · « fold · − minimize). App-level, not the session's: it opens the AGENDA tab exactly as the
 * toggleAgenda shortcut does (useAgendaToggle answers AGENDA_TOGGLE_EVENT), so pressing the shortcut there comes
 * back to this panel. The badge is the open-task count the NavBar AGENDA tab shows.
 *
 * Shown only where that round trip runs: the vertical strip, not Lite, not a pop-out window (SessionSwitcher).
 */
import { useCallback } from 'react';
import IconButton from '@/components/ui/IconButton';
import { AgendaIcon } from '@/components/ui/icons';
import { AGENDA_TOGGLE_EVENT } from '@/lib/agendaToggle';
import { agendaButtonLabel, countOpenTasks, openTaskBadge } from '@/lib/agendaCount';
import { keyComboToGlyphs } from '@/lib/shortcutKeys';
import { useAgendaStore } from '@/stores/agendaStore';
import { useShortcutStore } from '@/stores/shortcutStore';
import styles from '@/styles/modules/DetailPanel.module.css';

export default function AgendaPanelButton() {
  const open = useAgendaStore((s) => countOpenTasks(s.tasks.values()));
  const keys = useShortcutStore((st) => {
    const combo = st.bindings.find((b) => b.actionId === 'toggleAgenda')?.combo ?? null;
    return combo ? keyComboToGlyphs(combo) : '';
  });
  const openAgenda = useCallback(() => {
    document.dispatchEvent(new CustomEvent(AGENDA_TOGGLE_EVENT));
  }, []);

  return (
    <span className={styles.switcherAgendaBtn}>
      <IconButton
        size="sm"
        label={keys ? `Agenda  ${keys}` : 'Agenda'}
        description={open > 0 ? `${open} open task${open === 1 ? '' : 's'}` : undefined}
        ariaLabel={agendaButtonLabel(open)}
        onClick={openAgenda}
      >
        <AgendaIcon />
        {open > 0 && (
          <span className={styles.switcherAgendaCount} aria-hidden="true">{openTaskBadge(open)}</span>
        )}
      </IconButton>
    </span>
  );
}
