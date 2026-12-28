/**
 * SessionTagRows — the Mac rail's room and project chips on the phone's Sessions list (Dec 29 2026; they were in the
 * View sheet):
 *
 *   Rooms     ■ Zoe 1  ■ XClaude 7  +5
 *   Projects  agent-manager 3  backend 2  +20
 *
 * One line each; "+N" opens the rest in place, and stays open on this phone (uiStore.railTagsOpen, the Mac's own flag).
 * Any number of chips can be on: the list shows sessions in any of them, by the same filter as the Mac's.
 */
import { useMemo, type CSSProperties } from 'react';
import type { Session } from '@/types';
import { useFoldedTagRow } from '@/hooks/useFoldedTagRow';
import { projectTagChips, roomTagChips, showsRailTagCloud, type RailTagChip } from '@/lib/railTags';
import { useRoomStore } from '@/stores/roomStore';
import { useUiStore, type RailTagsOpen } from '@/stores/uiStore';
import styles from '@/styles/modules/mobile/SessionTagRows.module.css';

function TagRow({ row, label, noun, chips, onToggle }: {
  row: keyof RailTagsOpen; label: string; noun: string; chips: readonly RailTagChip[]; onToggle: (id: string) => void;
}) {
  const open = useUiStore((s) => s.railTagsOpen[row]);
  const setOpen = useUiStore((s) => s.setRailTagsOpen);
  const { rowRef, shown, hidden, measuring } = useFoldedTagRow(chips, open);
  return (
    <div ref={rowRef} className={styles.row} data-folded={open && !measuring ? undefined : ''} role="group" aria-label={label}>
      <span className={styles.label} aria-hidden="true" data-rail-tag-label="">{label}</span>
      {shown.map((c) => (
        <button
          key={c.id}
          type="button"
          className={styles.chip}
          aria-pressed={c.selected}
          aria-label={`${c.label}, ${c.count} ${c.count === 1 ? 'session' : 'sessions'}`}
          data-rail-tag=""
          onClick={() => onToggle(c.id)}
        >
          <span className={styles.pill}>
            {c.color && <span className={styles.dot} style={{ '--room-color': c.color } as CSSProperties} aria-hidden="true" />}
            <span className={styles.name}>{c.label}</span>
            <span className={styles.count}>{c.count}</span>
          </span>
        </button>
      ))}
      {hidden > 0 && !measuring && (
        <button
          type="button"
          className={styles.chip}
          aria-expanded={open}
          aria-label={open ? `Show fewer ${noun}s` : `Show ${hidden} more ${noun}${hidden === 1 ? '' : 's'}`}
          onClick={() => setOpen(row, !open)}
        >
          <span className={`${styles.pill} ${styles.more}`}>{open ? 'Fewer' : `+${hidden}`}</span>
        </button>
      )}
    </div>
  );
}

/** `sessions`: every live session here, before the room and project choice: what the chips count. */
export default function SessionTagRows({ sessions, projectOrder }: { sessions: readonly Session[]; projectOrder: readonly string[] }) {
  const rooms = useRoomStore((s) => s.rooms);
  const roomIds = useUiStore((s) => s.selectedRoomIds);
  const projectKeys = useUiStore((s) => s.selectedProjectKeys);
  const toggleRoom = useUiStore((s) => s.toggleRoomFilter);
  const toggleProject = useUiStore((s) => s.toggleProjectFilter);
  const roomChips = useMemo(() => roomTagChips(rooms, sessions, roomIds), [rooms, sessions, roomIds]);
  const projectChips = useMemo(() => projectTagChips(sessions, projectKeys, projectOrder), [sessions, projectKeys, projectOrder]);
  if (!showsRailTagCloud(roomChips, projectChips)) return null;
  return (
    <div className={styles.rows}>
      {roomChips.length > 0 && <TagRow row="rooms" label="Rooms" noun="room" chips={roomChips} onToggle={toggleRoom} />}
      {/* One project is nothing to choose between, unless it is what the list is narrowed to. */}
      {(projectChips.length > 1 || projectChips.some((c) => c.selected)) && (
        <TagRow row="projects" label="Projects" noun="project" chips={projectChips} onToggle={toggleProject} />
      )}
    </div>
  );
}
