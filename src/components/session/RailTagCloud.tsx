/**
 * RailTagCloud — the left rail's room and project chips (Dec 24 2026), under the search box and the computer row:
 *
 *   Rooms     ● XCLAUDE 4  ● Ops 2  +5
 *   Projects  agent-manager 3  site 1  +4
 *   filtering: XCLAUDE, agent-manager  ✕
 *
 * A room chip is the View menu's room checkbox in another place: both toggle uiStore.selectedRoomIds, so they always
 * agree. A project chip toggles uiStore.selectedProjectKeys (useSessionStrip filters by it after the rooms). Counts
 * are over `sessions`, the ones the rail lists for the computers shown (lib/railTags.ts).
 *
 * Each row folds at one line (two until Dec 27 2026): the chips are measured once laid out, and the rest go behind "+N" (open state saved
 * in uiStore.railTagsOpen). No floating overlay: the rest open in place.
 *
 * Full edition only (IS_LITE draws nothing). The phone's Sessions screen draws its own rows over the same chips and
 * fold (mobile/screens/SessionTagRows).
 */
import { useMemo } from 'react';
import { IS_LITE } from '@/lib/edition';
import { useFoldedTagRow } from '@/hooks/useFoldedTagRow';
import {
  projectTagChips,
  railFilterNames,
  roomTagChips,
  showsRailTagCloud,
  type RailTagChip,
} from '@/lib/railTags';
import { useRoomStore } from '@/stores/roomStore';
import { useUiStore, type RailTagsOpen } from '@/stores/uiStore';
import type { Session } from '@/types';
import styles from '@/styles/modules/RailTagCloud.module.css';

interface Props {
  /** The sessions the rail lists for the computers shown (before the room, project and search filters). */
  sessions: readonly Session[];
}

export default function RailTagCloud({ sessions }: Props) {
  if (IS_LITE) return null;
  return <RailTagCloudBody sessions={sessions} />;
}

function RailTagCloudBody({ sessions }: Props) {
  const rooms = useRoomStore((s) => s.rooms);
  const selectedRoomIds = useUiStore((s) => s.selectedRoomIds);
  const toggleRoomFilter = useUiStore((s) => s.toggleRoomFilter);
  const clearRoomFilter = useUiStore((s) => s.clearRoomFilter);
  const selectedProjectKeys = useUiStore((s) => s.selectedProjectKeys);
  const toggleProjectFilter = useUiStore((s) => s.toggleProjectFilter);
  const clearProjectFilter = useUiStore((s) => s.clearProjectFilter);
  const projectOrder = useUiStore((s) => s.projectOrder);

  const roomChips = useMemo(() => roomTagChips(rooms, sessions, selectedRoomIds), [rooms, sessions, selectedRoomIds]);
  const projectChips = useMemo(
    () => projectTagChips(sessions, selectedProjectKeys, projectOrder),
    [sessions, selectedProjectKeys, projectOrder],
  );
  return (
    <TagCloud
      roomChips={roomChips}
      projectChips={projectChips}
      onToggleRoom={toggleRoomFilter}
      onToggleProject={toggleProjectFilter}
      onClear={() => { clearRoomFilter(); clearProjectFilter(); }}
    />
  );
}

/** The cloud itself, over any chips: this computer's above, another computer's in RemoteTagCloud. */
export function TagCloud({ roomChips, projectChips, onToggleRoom, onToggleProject, onClear }: {
  roomChips: readonly RailTagChip[];
  projectChips: readonly RailTagChip[];
  onToggleRoom: (id: string) => void;
  onToggleProject: (key: string) => void;
  onClear: () => void;
}) {
  const open = useUiStore((s) => s.railTagsOpen);
  const setOpen = useUiStore((s) => s.setRailTagsOpen);
  if (!showsRailTagCloud(roomChips, projectChips)) return null;
  const names = railFilterNames(roomChips, projectChips);

  return (
    <div className={styles.cloud}>
      {roomChips.length > 0 && (
        <TagRow row="rooms" label="Rooms" noun="room" chips={roomChips} open={open.rooms} onOpenChange={setOpen} onToggle={onToggleRoom} />
      )}
      {projectChips.length > 0 && (
        <TagRow row="projects" label="Projects" noun="project" chips={projectChips} open={open.projects} onOpenChange={setOpen} onToggle={onToggleProject} />
      )}
      {names.length > 0 && (
        <p className={styles.filterLine}>
          <span className={styles.filterText} title={names.join(', ')}>filtering: {names.join(', ')}</span>
          <button
            type="button"
            className={styles.clear}
            aria-label="Clear room and project filters"
            title="Clear room and project filters"
            onClick={onClear}
          >
            <span aria-hidden="true">✕</span>
          </button>
        </p>
      )}
    </div>
  );
}

interface TagRowProps {
  row: keyof RailTagsOpen;
  label: string;
  noun: string;
  chips: readonly RailTagChip[];
  open: boolean;
  onOpenChange: (row: keyof RailTagsOpen, open: boolean) => void;
  onToggle: (id: string) => void;
}

const countText = (n: number): string => `${n} session${n === 1 ? '' : 's'}`;

function TagRow({ row, label, noun, chips, open, onOpenChange, onToggle }: TagRowProps) {
  const { rowRef, shown, hidden, measuring } = useFoldedTagRow(chips, open);
  return (
    <div ref={rowRef} className={`${styles.row}${open && !measuring ? '' : ` ${styles.folded}`}`} role="group" aria-label={label} data-rail-tags-row="">
      <span className={styles.rowLabel} aria-hidden="true" data-rail-tag-label="">{label}</span>
      {shown.map((chip) => (
        <button
          key={chip.id}
          type="button"
          className={styles.chip}
          aria-pressed={chip.selected}
          aria-label={`${chip.label}, ${countText(chip.count)}`}
          title={`${chip.title}: ${countText(chip.count)}`}
          data-rail-tag=""
          onClick={() => onToggle(chip.id)}
        >
          {chip.color && (
            <span className={styles.dot} style={{ '--tag-color': chip.color } as React.CSSProperties} aria-hidden="true" />
          )}
          <span className={styles.label}>{chip.label}</span>
          <span className={styles.count} aria-hidden="true">{chip.count}</span>
        </button>
      ))}
      {hidden > 0 && !measuring && (
        <button
          type="button"
          className={styles.more}
          aria-expanded={open}
          aria-label={open ? `Show fewer ${noun}s` : `Show ${hidden} more ${noun}${hidden === 1 ? '' : 's'}`}
          onClick={() => onOpenChange(row, !open)}
        >
          {open ? 'Fewer' : `+${hidden}`}
        </button>
      )}
    </div>
  );
}
