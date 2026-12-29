/**
 * ViewModeSwitch — the one List view / Card view control (Dec 10 2026), first drawn on RESOURCES → Projects.
 * Two IconButtons in a labelled group, each with its tooltip and pressed state, so every list that offers
 * both layouts looks and works the same (Projects, Prompt Queue, Agenda, PROMPTS, HISTORY).
 * The choice itself is the caller's: a store, or `useViewMode` (src/hooks/useViewMode.ts).
 */
import IconButton from './IconButton';
import { BoardModeIcon, CompactModeIcon, DetailedModeIcon } from './icons';
import styles from '@/styles/modules/ViewModeSwitch.module.css';

export type ViewMode = 'list' | 'card';

export interface ViewModeSwitchProps {
  /** Null while `board` is on. */
  value: ViewMode | null;
  onChange: (mode: ViewMode) => void;
  /** AGENDA's third layout, its columns (Dec 29 2026), drawn first. */
  board?: { pressed: boolean; onSelect: () => void };
  /** `sm` (24px) for a dense header such as the Prompt Queue's; `md` (28px) elsewhere. */
  size?: 'md' | 'sm';
  /** The group's name; "View" unless the surface already has another "View" group (PROMPTS' List | Days). */
  ariaLabel?: string;
  className?: string;
}

export default function ViewModeSwitch({ value, onChange, board, size = 'md', ariaLabel = 'View', className }: ViewModeSwitchProps) {
  const pick = (mode: ViewMode) => () => {
    if (mode !== value) onChange(mode);
  };
  return (
    <span className={className ? `${styles.root} ${className}` : styles.root} role="group" aria-label={ariaLabel}>
      {board && (
        <IconButton label="Board view" size={size} pressed={board.pressed} onClick={() => { if (!board.pressed) board.onSelect(); }}>
          <BoardModeIcon />
        </IconButton>
      )}
      {/* With a board first, its two neighbours read Cards then List; on its own the pair stays List then Card. */}
      {(board ? (['card', 'list'] as const) : (['list', 'card'] as const)).map((mode) => (
        <IconButton key={mode} label={mode === 'list' ? 'List view' : 'Card view'} size={size} pressed={value === mode} onClick={pick(mode)}>
          {mode === 'list' ? <CompactModeIcon /> : <DetailedModeIcon />}
        </IconButton>
      ))}
    </span>
  );
}
