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
 * Full edition only (IS_LITE draws nothing); the phone's Sessions screen does not use it.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IS_LITE } from '@/lib/edition';
import {
  foldChips,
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

/** The "+N" chip's width when the row's --more-width can't be read (jsdom): it is not drawn while the chips are measured. */
const MORE_CHIP_WIDTH = 44;
/** The row's gap when the computed style has none to read (jsdom). */
const DEFAULT_GAP = 4;
const MAX_LINES = 1;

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

/** What a fold was measured for: the row's width and every chip's words. Any change measures again. */
function signatureOf(width: number, chips: readonly RailTagChip[]): string {
  return `${width}\n${chips.map((c) => `${c.id}\t${c.label}\t${c.count}\t${c.selected ? 1 : 0}`).join('\n')}`;
}

function TagRow({ row, label, noun, chips, open, onOpenChange, onToggle }: TagRowProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [fit, setFit] = useState<{ sig: string; count: number } | null>(null);
  const sig = signatureOf(width, chips);
  // Every chip is drawn for one layout pass whenever the fold is out of date, so each can be measured; the fold
  // lands before the browser paints (useLayoutEffect), so the full row never shows. Measured at the folded chips'
  // width, open or not, so Fewer folds to what fits.
  const measuring = fit?.sig !== sig;
  const foldsAt = fit && !measuring ? fit.count : chips.length;
  const folds = foldsAt < chips.length;
  const shown = open || !folds ? chips : chips.slice(0, foldsAt);

  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!measuring || !el) return;
    const style = getComputedStyle(el);
    const gap = parseFloat(style.columnGap) || DEFAULT_GAP;
    const available = el.getBoundingClientRect().width
      - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    const moreWidth = parseFloat(style.getPropertyValue('--more-width')) || MORE_CHIP_WIDTH;
    const lead = [...el.querySelectorAll<HTMLElement>('[data-rail-tag-label]')].map((n) => n.getBoundingClientRect().width);
    const widths = [...el.querySelectorAll<HTMLElement>('[data-rail-tag]')].map((n) => n.getBoundingClientRect().width);
    const count = foldChips([...lead, ...widths], available, gap, moreWidth, MAX_LINES) - lead.length;
    setFit({ sig, count: Math.max(0, count) });
  }, [measuring, sig]);

  // A wider or narrower rail folds again.
  useEffect(() => {
    const el = rowRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const hidden = chips.length - foldsAt;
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
      {folds && !measuring && (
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
