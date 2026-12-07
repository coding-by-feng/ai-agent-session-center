/**
 * ShortcutsPanel - Keyboard shortcuts reference overlay.
 * Triggered by pressing "?" or clicking the shortcuts button.
 * Reads bindings dynamically from the shortcut store.
 */
import { useId } from 'react';
import { useInRouterContext, useNavigate } from 'react-router';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { useUiStore } from '@/stores/uiStore';
import { useShortcutStore } from '@/stores/shortcutStore';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { SECTION_ORDER, keyComboToString } from '@/lib/shortcutKeys';
import { IS_LITE } from '@/lib/edition';
import styles from '@/styles/modules/Modal.module.css';

/** Non-customizable shortcuts shown alongside the store bindings. */
const EXTRA_SHORTCUTS: { section: string; items: { key: string; description: string }[] }[] = [
  {
    // Plain keys (useKeyboardShortcuts), outside a text field or terminal only.
    section: 'Session Switch',
    items: [
      { key: '[', description: 'Back to the previous session' },
      { key: ']', description: 'Latest session that finished' },
    ],
  },
  {
    section: 'Terminal',
    // Lite has no Refresh button to pair this key with.
    items: [
      // useTerminal's own key: the terminal takes over the panel (the page-wide fullscreen
      // that also fired on it was removed Nov 18 2026; the window menu has ⌃⌘F / F11).
      { key: 'Alt+F11', description: 'Fullscreen terminal' },
      ...(IS_LITE ? [] : [{ key: 'Alt+Cmd/Ctrl+R', description: 'Refresh terminal' }]),
    ],
  },
  {
    section: 'File Browser',
    items: [
      { key: 'Cmd/Ctrl+F', description: 'Find in current file' },
      ...(IS_LITE ? [] : [{ key: 'Cmd/Ctrl+Shift+F', description: 'Global search across sessions' }]),
    ],
  },
];

/**
 * Brings the LIVE board's Getting started guide back (lib/firstRunGuide.ts),
 * steps from the start: closes any session panel and goes to LIVE, where it
 * is drawn. Off while the 3D scene is on, which has no board. Needs the router,
 * so the panel renders it only inside one.
 */
function GettingStartedButton() {
  const navigate = useNavigate();
  const closeModal = useUiStore((s) => s.closeModal);
  const scene3dOn = useSettingsStore((s) => s.scene3dEnabled) && !IS_LITE;
  const noteId = useId();
  const reopen = () => {
    useSessionStore.getState().deselectSession();
    useFirstRunGuideStore.getState().reopen();
    closeModal();
    navigate('/');
  };
  return (
    <>
      <Button size="sm" onClick={reopen} disabled={scene3dOn} aria-describedby={scene3dOn ? noteId : undefined}>
        Getting started guide
      </Button>
      {scene3dOn && (
        <span id={noteId} className={styles.shortcutsNote}>
          Shown on the LIVE page with the 3D scene off.
        </span>
      )}
    </>
  );
}

/** Session-switch action IDs that should be collapsed into one row. */
const SESSION_SWITCH_RE = /^switchSession\d$/;

export default function ShortcutsPanel() {
  const bindings = useShortcutStore((s) => s.bindings);
  const openModal = useUiStore((s) => s.openModal);
  const inRouter = useInRouterContext();

  // Group store bindings by section, collapsing session-switch into one row
  const sections = SECTION_ORDER.map((section) => {
    const sectionBindings = bindings.filter((b) => b.section === section);
    const switchBindings = sectionBindings.filter((b) => SESSION_SWITCH_RE.test(b.actionId));
    // Skip unbound (null combo) entries — they add no value to the reference panel
    const otherBindings = sectionBindings
      .filter((b) => !SESSION_SWITCH_RE.test(b.actionId))
      .filter((b) => b.combo !== null);

    const storeItems = otherBindings.map((b) => ({
      key: keyComboToString(b.combo),
      description: b.label,
    }));

    // Collapse session-switch 1–9 into a single summary row
    if (switchBindings.length > 0) {
      const sample = switchBindings[0].combo;
      const prefix = sample ? [
        sample.ctrlKey && 'Ctrl',
        sample.altKey && 'Alt',
        sample.metaKey && 'Cmd',
        sample.shiftKey && 'Shift',
      ].filter(Boolean).join('+') : '';
      storeItems.unshift({
        key: prefix ? `${prefix}+1–9` : '1–9',
        description: 'Switch to session 1–9',
      });
    }

    const extraItems = EXTRA_SHORTCUTS
      .filter((g) => g.section === section)
      .flatMap((g) => g.items);
    return { section, items: [...storeItems, ...extraItems] };
  }).filter((g) => g.items.length > 0);

  return (
    <Modal modalId="shortcuts">
      <div className={styles.shortcutsPanel}>
        <div className={styles.shortcutsHeader}>
          <h3>KEYBOARD SHORTCUTS</h3>
        </div>
        <div className={styles.shortcutsBody}>
          {sections.map((group) => (
            <div key={group.section} className={styles.shortcutsSection}>
              <h4>{group.section}</h4>
              <div className={styles.shortcutList}>
                {group.items.map((item) => (
                  <div key={item.description} className={styles.shortcutRow}>
                    <span>{item.description}</span>
                    <kbd>{item.key}</kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {/* The shared kit (AASC-11): it was inline styles with a JS hover, no focus ring. */}
          <div className={styles.shortcutsActions}>
            {!IS_LITE && (
              <Button size="sm" onClick={() => openModal('shortcut-settings')}>
                Customize…
              </Button>
            )}
            {inRouter && <GettingStartedButton />}
          </div>
        </div>
      </div>
    </Modal>
  );
}
