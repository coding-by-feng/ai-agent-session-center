/**
 * CallFocusList — the focus panel's ☰ view (Dec 24 2026, voice-ui-spec Part 5): one row per entry (a colour dot, the
 * title, its state, [Handle] / [📞 Call]) with the sessions below it as an indented tree.
 */
import type { FocusEntry, FocusGroups } from '@/lib/voice/callFocusTree';
import { activateEntry, DescendantTree, EntryActions, entryState, robotColor } from './focusParts';
import styles from '@/styles/modules/CallFocus.module.css';

function Row({ entry, now }: { entry: FocusEntry; now: number }) {
  const { look, text } = entryState(entry, now);
  return (
    <li className={styles.listItem} data-look={look}>
      <div className={styles.listRow}>
        <button type="button" className={styles.listMain} data-focus-entry="" onClick={() => activateEntry(entry)}
          aria-label={`${entry.title}, ${text}. ${entry.call ? 'Go to this call' : 'Open it'}`} title={entry.title}>
          <span className={styles.listDot} style={{ background: robotColor(entry.session) }} aria-hidden="true" />
          <span className={styles.listTitle}>{entry.title}</span>
          <span className={styles.avatarState} data-look={look}>{text}</span>
        </button>
        <EntryActions entry={entry} look={look} />
      </div>
      <DescendantTree entry={entry} />
    </li>
  );
}

export default function CallFocusList({ groups, now }: { groups: FocusGroups; now: number }) {
  return (
    <>
      {groups.inCall.length > 0 && (
        <section className={styles.group} aria-label="In a call">
          <h2 className={styles.groupTitle}>In a call</h2>
          <ul className={styles.list}>{groups.inCall.map((e) => <Row key={e.key} entry={e} now={now} />)}</ul>
        </section>
      )}
      {groups.pinned.length > 0 && (
        <section className={styles.group} aria-label="Pinned">
          <h2 className={styles.groupTitle}>Pinned</h2>
          <ul className={styles.list}>{groups.pinned.map((e) => <Row key={e.key} entry={e} now={now} />)}</ul>
        </section>
      )}
    </>
  );
}
