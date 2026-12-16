/**
 * TabLayoutMenu — one layout icon at the right of the PROJECT and BROWSER tabs (Dec 16 2026). It replaced the three
 * icons each tab carried (side by side with Terminal, stacked with Terminal, its own window): the click opens a small
 * menu that holds them, the current layout checked.
 *
 * The trigger sits inside the tab's own <button>, as the three icons did, so it is a `role="button"` span and stops
 * its click and keys from reaching the tab. The menu is portaled to <body> with `position: fixed`, under the trigger's
 * right edge, flipped above it and clamped inside the viewport when it would not fit. React still bubbles the portal's
 * events to the tab, so the menu stops its clicks and keys too. Escape, a click outside, a
 * scroll or a resize closes it; ↑ ↓ move between its items.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MENU_VIEWPORT_MARGIN } from '@/lib/terminalCommandTrigger';
import styles from '@/styles/modules/DetailPanel.module.css';

export interface TabLayoutItem {
  key: string;
  /** The action's name, as its tooltip had it ("Merge with Terminal", "Separate tabs", "Detach … window"). */
  label: string;
  description?: string;
  icon: ReactNode;
  /** The layout in use now: drawn with a ✓. Absent for an action that is no layout (its own window). */
  checked?: boolean;
  /** Starts a group of its own, after a rule: the window action is a different verb from the two layouts. */
  separated?: boolean;
  onSelect: () => void;
}

interface Props {
  /** The trigger's accessible name, e.g. "Project layout". */
  label: string;
  items: readonly TabLayoutItem[];
}

const GAP_PX = 4;

export default function TabLayoutMenu({ label, items }: Props) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback((refocus = false) => {
    setOpen(false);
    setPos(null);
    if (refocus) triggerRef.current?.focus();
  }, []);

  // Place it once it has a size: under the trigger's right edge, above it when there is no room below, never past
  // the viewport's edges.
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const t = trigger.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    const m = MENU_VIEWPORT_MARGIN;
    const below = t.bottom + GAP_PX;
    const top = below + height > window.innerHeight - m ? Math.max(m, t.top - GAP_PX - height) : below;
    const left = Math.min(Math.max(m, t.right - width), Math.max(m, window.innerWidth - m - width));
    setPos({ top, left });
  }, [open]);

  // Into the menu once it is placed: while it is still hidden for measuring, a focus call does nothing.
  useEffect(() => {
    if (pos) menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [pos]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close();
    };
    const onAway = () => close();
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('resize', onAway);
    window.addEventListener('scroll', onAway, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('resize', onAway);
      window.removeEventListener('scroll', onAway, true);
    };
  }, [open, close]);

  const toggle = () => (open ? close() : setOpen(true));

  const onTriggerKey = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) setOpen(true);
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      all[(at + step + all.length) % all.length]?.focus();
    }
  };

  return (
    <>
      <span
        ref={triggerRef}
        className={styles.splitToggle}
        role="button"
        tabIndex={0}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        data-open={open ? 'true' : undefined}
        onClick={(e) => {
          e.stopPropagation();
          toggle();
        }}
        onKeyDown={onTriggerKey}
      >
        <LayoutIcon />
      </span>
      {open && createPortal(
        <div
          ref={menuRef}
          className={styles.tabLayoutMenu}
          role="menu"
          aria-label={label}
          style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: 'hidden' }}
          // Portaled to <body>, but React bubbles through the component tree: without these the tab's own <button>
          // got every click and key too, and its click undid the layout just picked (Dec 17 2026).
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            onMenuKey(e);
          }}
        >
          {items.map((item) => (
            <div key={item.key} className={item.separated ? styles.tabLayoutGroup : undefined}>
              <button
                type="button"
                role="menuitem"
                className={styles.tabLayoutItem}
                aria-label={item.label}
                aria-current={item.checked ? 'true' : undefined}
                title={item.description}
                onClick={() => {
                  close();
                  item.onSelect();
                }}
              >
                <span className={styles.tabLayoutCheck} aria-hidden="true">{item.checked ? '✓' : ''}</span>
                <span className={styles.tabLayoutLabel}>{item.label}</span>
                <span className={styles.tabLayoutIcon} aria-hidden="true">{item.icon}</span>
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

/** Two panes and a caret: "how this tab is laid out", drawn like the tab bar's other icons. */
function LayoutIcon() {
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="1" y="1.5" width="10" height="11" rx="1.5" />
      <line x1="6" y1="1.5" x2="6" y2="12.5" />
      <path d="M12.5 6l1.5 1.5L15.5 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
