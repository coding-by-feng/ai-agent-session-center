/**
 * ComputerScopeRow — which computers' sessions the strip shows, as one row of choices (plan Part B, Dec 19 2026):
 *
 *   [All] [This Mac] [Mac mini 2] [MacBook Air]       ⇧⌘[ / ⇧⌘] step through them; the Switch panel's 1–9 pick one
 *
 * A computer's choice carries how many of its sessions wait on you. The same filter as the View menu's Computer
 * section (useComputerFilterStore), so both always agree. Drawn only with another computer paired.
 */
import { scopeChoices, type ScopeComputer } from '@/lib/computerScope';
import type { ComputerFilter } from '@/lib/remoteStrip';
import styles from '@/styles/modules/ComputerScopeRow.module.css';

interface Props {
  computers: readonly ScopeComputer[];
  checks: Readonly<Record<string, { needsYou?: number | null } | undefined>>;
  filter: ComputerFilter;
  onChange: (filter: ComputerFilter) => void;
}

export default function ComputerScopeRow({ computers, checks, filter, onChange }: Props) {
  const choices = scopeChoices(computers, checks);
  if (choices.length <= 2) return null;
  return (
    <div className={styles.row} role="group" aria-label="Computers shown">
      {choices.map((c) => (
        <button
          key={c.filter}
          type="button"
          className={styles.choice}
          aria-pressed={filter === c.filter}
          title={c.needsYou > 0 ? `${c.label}: ${c.needsYou} need you` : c.label}
          onClick={() => { if (filter !== c.filter) onChange(c.filter); }}
        >
          <span className={styles.label}>{c.label}</span>
          {c.needsYou > 0 && <span className={styles.count} aria-label={`${c.needsYou} need you`}>{c.needsYou}</span>}
        </button>
      ))}
    </div>
  );
}
