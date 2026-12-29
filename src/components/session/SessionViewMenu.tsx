/**
 * SessionViewMenu — the session panel's one "View" menu (AASC-11).
 *
 * It replaces six bare icons that sat in a row in the header: the room filter,
 * the Rooms / Projects / Recent view switch, the status-colour legend, the card
 * density toggle (a List / Card switch in the rail's heading since Dec 27 2026), the dock toggle and maximize. They are settings, not verbs,
 * and most people could not tell them apart without hovering each one. Now they
 * are labelled items in one place, on the shared `Menu`, which also keeps the
 * list inside the window and works from the keyboard.
 *
 * The status-colour legend is reference, not a choice: it is the menu's footer,
 * outside role="menu".
 */
import { useMemo } from 'react';
import Menu, { type MenuSection } from '@/components/ui/Menu';
import {
  ActivityViewIcon,
  DockLeftIcon,
  DockTopIcon,
  MaximizeIcon,
  ProjectViewIcon,
  RoomViewIcon,
  ViewIcon,
} from '@/components/ui/icons';
import { STATUS_COLORS, STATUS_LEGEND } from '@/lib/sessionStatusStyle';
import { IS_LITE } from '@/lib/edition';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import type { SessionSortMode } from '@/stores/uiStore';
import type { Room } from '@/stores/roomStore';
import { computerFilterOf, type ComputerFilter } from '@/lib/remoteStrip';
import styles from '@/styles/modules/SessionViewMenu.module.css';

const VIEW_LABELS: Record<SessionSortMode, string> = {
  room: 'Rooms',
  project: 'Projects',
  activity: 'Recent activity',
};

const VIEW_HINTS: Record<SessionSortMode, string> = {
  room: 'Group sessions into their rooms',
  project: 'Group sessions by project directory, with buttons to start a new one',
  activity: 'One flat list, most recently active first',
};

const VIEW_ICONS: Record<SessionSortMode, () => React.ReactElement> = {
  room: () => <RoomViewIcon />,
  project: () => <ProjectViewIcon />,
  activity: () => <ActivityViewIcon />,
};

export interface SessionViewMenuProps {
  mode: SessionSortMode;
  onModeChange: (mode: SessionSortMode) => void;
  /** Rooms that hold a live session — the ones a filter can show. */
  rooms: readonly Pick<Room, 'id' | 'name'>[];
  selectedRoomIds: ReadonlySet<string>;
  onToggleRoom: (roomId: string) => void;
  onClearRooms: () => void;
  /** How many projects the rail tag cloud's project filter shows (Dec 24 2026); 0 or absent = no project filter. */
  selectedProjectCount?: number;
  /** Other computers whose shared sessions the strip can list (Nov 29 2026); none hides the Computers section. */
  computers?: readonly { id: string; name: string }[];
  computerFilter?: ComputerFilter;
  onComputerFilterChange?: (filter: ComputerFilter) => void;
  navPosition: 'top' | 'left';
  onToggleNavPosition: () => void;
  maximized: boolean;
  onToggleMaximized: () => void;
  className?: string;
}

export default function SessionViewMenu({
  mode,
  onModeChange,
  rooms,
  selectedRoomIds,
  onToggleRoom,
  onClearRooms,
  selectedProjectCount = 0,
  computers = NO_COMPUTERS,
  computerFilter = 'all',
  onComputerFilterChange,
  navPosition,
  onToggleNavPosition,
  maximized,
  onToggleMaximized,
  className,
}: SessionViewMenuProps) {
  const filtering = selectedRoomIds.size > 0;
  const effectsOn = useCardEffectStore((s) => s.on);
  const setEffectsOn = useCardEffectStore((s) => s.setOn);

  const sections = useMemo<MenuSection[]>(() => {
    const viewModes: SessionSortMode[] = ['room', 'project', 'activity'];
    return [
      {
        id: 'group',
        title: 'Group sessions',
        items: viewModes.map((m) => ({
          kind: 'radio' as const,
          id: `group-${m}`,
          label: VIEW_LABELS[m],
          hint: VIEW_HINTS[m],
          icon: VIEW_ICONS[m](),
          checked: m === mode,
          onSelect: () => { if (m !== mode) onModeChange(m); },
        })),
      },
      {
        id: 'rooms',
        title: 'Rooms shown',
        items: rooms.length === 0 ? [] : [
          {
            kind: 'checkbox' as const,
            id: 'rooms-all',
            label: 'All rooms',
            checked: !filtering,
            onSelect: () => { if (filtering) onClearRooms(); },
          },
          ...rooms.map((r) => ({
            kind: 'checkbox' as const,
            id: `room-${r.id}`,
            label: r.name,
            checked: selectedRoomIds.has(r.id),
            onSelect: () => onToggleRoom(r.id),
          })),
        ],
      },
      {
        id: 'computers',
        title: 'Computers shown',
        items: computers.length === 0 || !onComputerFilterChange ? [] : [
          { id: 'computers-all', label: 'All computers', filter: 'all' as ComputerFilter },
          { id: 'computers-local', label: 'This computer', filter: 'local' as ComputerFilter },
          ...computers.map((c) => ({ id: `computer-${c.id}`, label: c.name, filter: computerFilterOf(c.id) })),
        ].map(({ id, label, filter }) => ({
          kind: 'radio' as const,
          id,
          label,
          checked: computerFilter === filter,
          onSelect: () => { if (computerFilter !== filter) onComputerFilterChange(filter); },
        })),
      },
      {
        id: 'panel',
        title: 'Session list',
        items: [
          { kind: 'radio' as const, id: 'dock-top', label: 'On top', icon: <DockTopIcon />, checked: navPosition === 'top', onSelect: () => { if (navPosition !== 'top') onToggleNavPosition(); } },
          { kind: 'radio' as const, id: 'dock-left', label: 'On the left', icon: <DockLeftIcon />, checked: navPosition === 'left', onSelect: () => { if (navPosition !== 'left') onToggleNavPosition(); } },
          {
            kind: 'checkbox' as const,
            id: 'maximize',
            label: 'Hidden (maximize)',
            hint: maximized ? 'Bring the session list back (Esc)' : 'Hide the session list for more space',
            icon: <MaximizeIcon />,
            checked: maximized,
            onSelect: onToggleMaximized,
          },
          // This device's switch for the whole list; each session has its own in its alert level menu. None in Lite.
          ...(IS_LITE ? [] : [{
            kind: 'checkbox' as const,
            id: 'card-effects',
            label: 'Card effects',
            hint: 'Cards shake and glow when a session needs you or finishes',
            checked: effectsOn,
            onSelect: () => setEffectsOn(!effectsOn),
          }]),
        ],
      },
    ];
  }, [effectsOn, setEffectsOn, mode, onModeChange, rooms, filtering, selectedRoomIds, onToggleRoom, onClearRooms, computers, computerFilter, onComputerFilterChange, navPosition, onToggleNavPosition, maximized, onToggleMaximized]);

  const projectsFiltered = selectedProjectCount > 0;
  const state = [
    VIEW_LABELS[mode],
    filtering && `${selectedRoomIds.size} room${selectedRoomIds.size === 1 ? '' : 's'} shown`,
    projectsFiltered && `${selectedProjectCount} project${selectedProjectCount === 1 ? '' : 's'} shown`,
    computerFilterText(computerFilter, computers),
    maximized && 'list hidden',
  ].filter(Boolean).join(', ');

  // In the left rail's heading the trigger is its icon alone: the List / Card switch took the word's place (Dec 27 2026).
  const inRail = navPosition === 'left' && !maximized;

  return (
    <Menu
      label="View"
      triggerLabel={`View: ${state}`}
      triggerText={inRail ? <span className={styles.railViewIcon} aria-hidden="true"><ViewIcon /></span> : 'View'}
      triggerIcon={inRail ? undefined : <ViewIcon />}
      triggerDescription="Grouping, rooms and computers shown, and where the session list sits"
      active={mode !== 'room' || filtering || projectsFiltered || computerFilter !== 'all' || maximized}
      sections={sections}
      footer={<StatusLegend />}
      className={inRail ? `${className ?? ''} ${styles.railView}`.trim() : className}
    />
  );
}

const NO_COMPUTERS: readonly { id: string; name: string }[] = [];

/** The trigger's words for the Computer filter; nothing for All. */
function computerFilterText(filter: ComputerFilter, computers: readonly { id: string; name: string }[]): string | false {
  if (filter === 'all') return false;
  if (filter === 'local') return 'this computer only';
  const name = computers.find((c) => computerFilterOf(c.id) === filter)?.name;
  return name ? `${name} only` : false;
}

function StatusLegend() {
  return (
    <div role="group" aria-label="Status colours" className={styles.legend}>
      <div className={styles.legendTitle} aria-hidden="true">Status colours</div>
      <ul className={styles.legendList}>
        {STATUS_LEGEND.map(({ status, label }) => (
          <li key={status} className={styles.legendRow}>
            <span className={styles.swatch} style={{ background: STATUS_COLORS[status] ?? 'var(--text-dim)' }} aria-hidden="true" />
            {label}
          </li>
        ))}
      </ul>
    </div>
  );
}
