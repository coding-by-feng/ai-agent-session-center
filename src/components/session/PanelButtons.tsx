/**
 * PanelButtons — the session panel's own buttons: Agenda, « fold the list, − minimize. In the wide layout they open the
 * line over the sessions list, where the word "Sessions" was (Dec 29 2026); in the narrow rail, the usage line's end.
 */
import IconButton from '@/components/ui/IconButton';
import { CollapseRailIcon, MinimizeIcon } from '@/components/ui/icons';
import { IS_LITE } from '@/lib/edition';
import { isPopoutWindow } from '@/lib/windowRole';
import { useUiStore } from '@/stores/uiStore';
import styles from '@/styles/modules/DetailPanel.module.css';
import AgendaPanelButton from './AgendaPanelButton';

export function MinimizeButton({ onClick }: { onClick: () => void }) {
  return (
    // switcherMinimizeBtn: the phone breakpoint pulls it to the FRONT of the wrap order (it is how you get back to the
    // session list). On the wrapper: Tooltip wraps the button in a span, and that span is the flex item.
    <span className={styles.switcherMinimizeBtn}>
      <IconButton size="sm" label="Minimize" ariaLabel="Minimize session panel" onClick={onClick}>
        <MinimizeIcon />
      </IconButton>
    </span>
  );
}

export default function PanelButtons({ onMinimize }: { onMinimize?: () => void }) {
  const fold = useUiStore((s) => s.toggleNavRailCollapsed);
  return (
    <span className={styles.switcherPanelButtons}>
      {/* Only where useAgendaToggle answers the button: no AGENDA in Lite or in a pop-out window. */}
      {!IS_LITE && !isPopoutWindow() && <AgendaPanelButton />}
      <span className={styles.switcherCollapseBtn}>
        <IconButton size="sm" label="Collapse session panel" onClick={fold}>
          <CollapseRailIcon />
        </IconButton>
      </span>
      {onMinimize && <MinimizeButton onClick={onMinimize} />}
    </span>
  );
}
