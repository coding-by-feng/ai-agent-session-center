/**
 * ProjectPathLine — the project folder under the session title in the panel header (Dec 3 2026).
 *
 *   exmouth                          rest the pointer on it, or focus it: the full path in a tooltip
 *   /Users/kasonzhan/Documents/      click or tap: the full path in place (again: the name)
 *   claude/exmouth
 *
 * A tap shows no tooltip (Tooltip ignores the mouse events a tap emulates), so the click is how a touch screen
 * reads the path. The parent keys it by session, so switching session shows the folder name again.
 */
import { Fragment, useState, type ReactNode } from 'react';
import Tooltip from '@/components/ui/Tooltip';
import styles from '@/styles/modules/DetailPanel.module.css';

interface Props {
  /** The folder name shown by default (`session.projectName`). */
  name: string;
  /** The full path (`session.projectPath`). */
  path: string;
}

/** The path with a break opportunity after each separator, so it wraps between folders and never inside a name. */
function pathWithBreaks(path: string): ReactNode[] {
  return path.split(/(?<=[\\/])/).map((part, i, all) => (
    <Fragment key={i}>
      {part}
      {i < all.length - 1 && <wbr />}
    </Fragment>
  ));
}

export default function ProjectPathLine({ name, path }: Props) {
  const [expanded, setExpanded] = useState(false);
  return (
    <Tooltip
      label={expanded ? 'Show the folder name only' : path}
      description={expanded ? undefined : 'Click to show the full path here'}
      placement="bottom"
      triggerClassName={`${styles.switcherProject} ${styles.switcherProjectSlot}${expanded ? ` ${styles.switcherProjectOpen}` : ''}`}
    >
      <button
        type="button"
        className={styles.switcherProjectButton}
        aria-expanded={expanded}
        aria-label={expanded ? `Project folder ${path}: show the folder name only` : `Project folder ${name}: show the full path`}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className={styles.switcherProjectText}>{expanded ? pathWithBreaks(path) : name}</span>
      </button>
    </Tooltip>
  );
}
