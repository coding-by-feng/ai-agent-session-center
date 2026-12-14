import { NavLink, useLocation } from 'react-router';
import { useAgendaStore } from '@/stores/agendaStore';
import { useSessionStore } from '@/stores/sessionStore';
import { usePresenceStore, isLocalDevice } from '@/stores/presenceStore';
import { getClientId } from '@/lib/deviceIdentity';
import { openLiveSession } from '@/lib/liveSession';
import { useLiveHint } from '@/hooks/useLiveBoard';
import { IS_LITE, LITE_NAV_ROUTES } from '@/lib/edition';
import CountBadge from '@/components/ui/CountBadge';
import NewButton from '@/components/session/NewButton';
import { isPopoutWindow } from '@/lib/windowRole';
import { useT } from '@/stores/languageStore';
import type { MessageKey } from '@/lib/i18n';
import styles from '@/styles/modules/NavBar.module.css';

interface NavItem {
  to: string;
  label: MessageKey;
  /**
   * Shown only on a device the SERVER has confirmed is on this machine
   * (presence `isLocal`). For tabs whose routes answer loopback only — a phone
   * or a LAN browser would open a tab that can only 404. Deliberately not a
   * size or `electronAPI` check: a desktop browser on the LAN is remote too.
   */
  localOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'nav.live' },
  { to: '/agenda', label: 'nav.agenda' },
  // The session list and the cross-session prompt trace answer the host only
  // (403 HISTORY_HOST_ONLY, AASC-29): a Client app or LAN browser would open a
  // tab that can only show that refusal.
  { to: '/history', label: 'nav.history', localOnly: true },
  { to: '/prompts', label: 'nav.prompts', localOnly: true },
  { to: '/queue', label: 'nav.queue' },
  { to: '/review', label: 'nav.review' },
  // Every Claude Code / Codex resource on this machine — reads ~/.claude and
  // ~/.codex, so /api/resources answers loopback only.
  { to: '/resources', label: 'nav.resources', localOnly: true },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function NavBar() {
  const tasks = useAgendaStore((s) => s.tasks);
  const deselectSession = useSessionStore((s) => s.deselectSession);
  const t = useT();

  const incompleteCount = Array.from(tasks.values()).filter((t) => !t.completed).length;

  // Unknown (presence not loaded yet) reads as not-local: the absent state is
  // the safe state, so a local-only tab appears once the server confirms it.
  const isLocal = usePresenceStore((s) => isLocalDevice(s.devices, getClientId()));
  const navItems = NAV_ITEMS.filter(
    (i) => !(i.localOnly && !isLocal) && (!IS_LITE || LITE_NAV_ROUTES.has(i.to)),
  );
  // The LIVE board's one-time tip ("…or press LIVE") marks this tab with a dot
  // while it is up. A LIVE click that opens a session is one of the things it
  // teaches, so it retires the tip; one that opens nothing (no sessions yet)
  // has taught nothing and leaves it for later. See lib/liveHint.ts.
  const liveHint = useLiveHint(useLocation().pathname === '/');

  const onTabClick = (to: string) => {
    if (to !== '/') {
      deselectSession();
      return;
    }
    if (openLiveSession()) liveHint.dismiss();
  };

  return (
    <nav className={styles.nav}>
      {/* ＋ New leads the bar (Nov 17 2026): the one obvious way to start a session or make a room while
          no session panel is open; the session rail's strip carries the same button while one is. (From
          Oct 2026 until then the bar held the route tabs only and creation lived in the strip's small +.)
          The `?` shortcuts button and <DevicePresenceChip /> live in Header's `.stats` cluster. */}
      {!isPopoutWindow() && <NewButton className={styles.newButton} />}
      {navItems.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.to === '/'}
          // Switching to another tab closes the session panel so the target
          // view is visible (the panel overlays every route) and the dashboard
          // Header (hidden while a panel is open) returns. LIVE does the
          // opposite: it opens the panel on the session you had open — only
          // the panel's minimize (‒) hides it on LIVE. See lib/liveSession.ts.
          onClick={() => onTabClick(item.to)}
          className={({ isActive }) =>
            `${styles.navBtn} ${isActive ? styles.active : ''}`
          }
          // LiveHintCallout measures this tab to point its caret at it.
          data-live-tab={item.to === '/' ? '' : undefined}
          // The Getting started guide's Tabs step rings every other tab (lib/guideHighlight.ts).
          data-guide={item.to === '/' ? undefined : 'tab'}
        >
          {t(item.label)}
          {item.to === '/' && liveHint.visible && (
            <span className={styles.liveCueDot} data-live-cue="" aria-hidden="true" />
          )}
          {item.to === '/agenda' && incompleteCount > 0 && (
            <CountBadge
              count={incompleteCount}
              tone="accent"
              max={999}
              label={t(incompleteCount === 1 ? 'nav.openTasks.one' : 'nav.openTasks', { count: incompleteCount })}
            />
          )}
        </NavLink>
      ))}
    </nav>
  );
}
