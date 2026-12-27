/**
 * SessionViewSheet — the Sessions list's View button (Dec 25 2026; it was the "Group sessions by" sheet):
 *
 *   Look              (Card) (List)
 *   Group by          (Room) (Project) (Status) (Recent)
 *   Rooms shown       (■ Mobile 3) (■ Backend 2)
 *   Projects shown    (web 2) (api 2) (docs 1) (+3)
 *   Arrange sessions ›
 *
 * Nothing chosen under Rooms or Projects shows them all. Every choice shows on the list behind at once, so the sheet
 * stays open; only Arrange, which needs the list, closes it.
 */
import { useMemo, useState, type CSSProperties } from 'react';
import type { Session } from '@/types';
import { ListRow, ListSection, Sheet } from '../kit';
import { useUiStore } from '@/stores/uiStore';
import { usePhoneListViewStore, type PhoneListLook } from '@/stores/phoneListViewStore';
import { useRoomStore } from '@/stores/roomStore';
import { projectTagChips, roomTagChips, type RailTagChip } from '@/lib/railTags';
import { capTags } from '@/lib/chat/sessionsFilter';
import { GROUP_BY_OPTIONS, type SessionsGroupBy } from '@/lib/chat/sessionsModel';
import styles from '@/styles/modules/mobile/SessionView.module.css';

const FIT = ['fit'] as const;
const LOOKS: ReadonlyArray<{ value: PhoneListLook; label: string }> = [{ value: 'card', label: 'Card' }, { value: 'list', label: 'List' }];
const ROOMS_SHOWN = 8;
const PROJECTS_SHOWN = 3;

function TagRow({ title, chips, max, onToggle }: { title: string; chips: readonly RailTagChip[]; max: number; onToggle: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const { shown, hidden } = open ? { shown: [...chips], hidden: 0 } : capTags(chips, max);
  return (
    <div role="group" aria-label={title}>
      <h3 className={styles.heading}>{title}</h3>
      <div className={styles.pills}>
        {shown.map((c) => (
          <button
            key={c.id}
            type="button"
            className={styles.pill}
            aria-pressed={c.selected}
            aria-label={`${c.label}, ${c.count} ${c.count === 1 ? 'session' : 'sessions'}`}
            onClick={() => onToggle(c.id)}
          >
            {c.color && <span className={styles.dot} style={{ '--room-color': c.color } as CSSProperties} aria-hidden="true" />}
            <span className={styles.pillName}>{c.label}</span>
            <span className={styles.count}>{c.count}</span>
          </button>
        ))}
        {hidden > 0 && (
          <button type="button" className={styles.pill} onClick={() => setOpen(true)} aria-label={`Show ${hidden} more`}>+{hidden}</button>
        )}
      </div>
    </div>
  );
}

export interface SessionViewSheetProps {
  open: boolean;
  onClose: () => void;
  groupBy: SessionsGroupBy;
  onGroupBy: (next: SessionsGroupBy) => void;
  /** Every live session here, before the room and project choice: what the chips count. */
  sessions: readonly Session[];
  projectOrder: readonly string[];
}

export default function SessionViewSheet({ open, onClose, groupBy, onGroupBy, sessions, projectOrder }: SessionViewSheetProps) {
  const rooms = useRoomStore((s) => s.rooms);
  const roomIds = useUiStore((s) => s.selectedRoomIds);
  const projectKeys = useUiStore((s) => s.selectedProjectKeys);
  const toggleRoom = useUiStore((s) => s.toggleRoomFilter);
  const toggleProject = useUiStore((s) => s.toggleProjectFilter);
  const { look, setLook, setArranging } = usePhoneListViewStore();
  const roomChips = useMemo(() => roomTagChips(rooms, sessions, roomIds), [rooms, sessions, roomIds]);
  const projectChips = useMemo(() => projectTagChips(sessions, projectKeys, projectOrder), [sessions, projectKeys, projectOrder]);

  return (
    <Sheet open={open} onClose={onClose} title="View" detents={FIT} testId="session-view-sheet">
      <div className={styles.choices}>
        <div role="group" aria-label="Look">
          <h3 className={styles.heading}>Look</h3>
          <div className={styles.pills}>
            {LOOKS.map((l) => (
              <button key={l.value} type="button" className={styles.pill} aria-pressed={look === l.value} onClick={() => setLook(l.value)}>{l.label}</button>
            ))}
          </div>
        </div>
        <div role="group" aria-label="Group by">
          <h3 className={styles.heading}>Group by</h3>
          <div className={styles.pills}>
            {GROUP_BY_OPTIONS.map((g) => (
              <button key={g.value} type="button" className={styles.pill} aria-pressed={groupBy === g.value} onClick={() => onGroupBy(g.value)}>{g.label}</button>
            ))}
          </div>
        </div>
        {roomChips.length > 0 && <TagRow title="Rooms shown" chips={roomChips} max={ROOMS_SHOWN} onToggle={toggleRoom} />}
        {(projectChips.length > 1 || projectChips.some((c) => c.selected)) && (
          <TagRow title="Projects shown" chips={projectChips} max={PROJECTS_SHOWN} onToggle={toggleProject} />
        )}
      </div>
      <ListSection label="Arrange">
        <ListRow
          title="Arrange sessions"
          chevron={groupBy === 'room'}
          disabledReason={groupBy === 'room' ? undefined : 'Group by Room first.'}
          onClick={() => {
            setArranging(true);
            onClose();
          }}
        />
      </ListSection>
    </Sheet>
  );
}
