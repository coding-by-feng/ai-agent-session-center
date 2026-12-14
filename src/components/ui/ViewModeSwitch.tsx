/**
 * ViewModeSwitch — the one List view / Card view control (Dec 10 2026), first drawn on RESOURCES → Projects.
 * Two IconButtons in a labelled group, each with its tooltip and pressed state, so every list that offers
 * both layouts looks and works the same (Projects, Prompt Queue, Agenda, PROMPTS, HISTORY).
 * The choice itself is the caller's: a store, or `useViewMode` (src/hooks/useViewMode.ts).
 */
import IconButton from './IconButton';
import { CompactModeIcon, DetailedModeIcon } from './icons';
import styles from '@/styles/modules/ViewModeSwitch.module.css';

export type ViewMode = 'list' | 'card';

export interface ViewModeSwitchProps {
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
  /** `sm` (24px) for a dense header such as the Prompt Queue's; `md` (28px) elsewhere. */
  size?: 'md' | 'sm';
  /** The group's name; "View" unless the surface already has another "View" group (PROMPTS' List | Days). */
  ariaLabel?: string;
  className?: string;
}

export default function ViewModeSwitch({ value, onChange, size = 'md', ariaLabel = 'View', className }: ViewModeSwitchProps) {
  const pick = (mode: ViewMode) => () => {
    if (mode !== value) onChange(mode);
  };
  return (
    <span className={className ? `${styles.root} ${className}` : styles.root} role="group" aria-label={ariaLabel}>
      <IconButton label="List view" size={size} pressed={value === 'list'} onClick={pick('list')}>
        <CompactModeIcon />
      </IconButton>
      <IconButton label="Card view" size={size} pressed={value === 'card'} onClick={pick('card')}>
        <DetailedModeIcon />
      </IconButton>
    </span>
  );
}
