/**
 * CallFocusAvatars — the focus panel's 2D view (the default; Dec 24 2026, voice-ui-spec Part 5): call-app style round
 * avatars, the bot in the session's robot colour. The live call's is larger with a green ring that pulses while the call
 * speaks (lines growing: the audio player reports no level), a waiting one has an amber ring, a paused one is grey and
 * dim. Title, state and the sessions below follow under each. A narrow window stacks them, live first.
 */
import type { FocusEntry, FocusGroups } from '@/lib/voice/callFocusTree';
import BotLogo from '@/components/ui/BotLogo';
import { activateEntry, DescendantTree, EntryActions, entryState, robotColor } from './focusParts';
import styles from '@/styles/modules/CallFocus.module.css';

/** A call speaks: its last line grew within this long. */
const SPEAKING_MS = 1_500;

function speaking(entry: FocusEntry, now: number): boolean {
  const last = entry.call?.lines[entry.call.lines.length - 1];
  return !!last && last.role !== 'you' && now - last.at < SPEAKING_MS;
}

function Avatar({ entry, now }: { entry: FocusEntry; now: number }) {
  const { look, text } = entryState(entry, now);
  const name = `${entry.title}, ${text}. ${entry.call ? (look === 'live' ? 'Live call' : 'Go to this call') : 'Open it'}`;
  return (
    // A card with a tree under it takes a whole row in a narrow window (CallFocus.module.css).
    <li className={styles.avatarCell} data-look={look} data-has-tree={entry.rows.length > 0 || entry.hiddenFinished > 0 || undefined}>
      <button
        type="button"
        className={styles.avatar}
        data-focus-entry=""
        data-look={look}
        data-speaking={(look === 'live' && speaking(entry, now)) || undefined}
        style={{ '--robot': robotColor(entry.session) } as React.CSSProperties}
        onClick={() => activateEntry(entry)}
        aria-label={name}
        title={entry.title}
      >
        <span className={styles.avatarFace} aria-hidden="true"><BotLogo size={look === 'live' ? 56 : 40} /></span>
      </button>
      <span className={styles.avatarTitle} title={entry.title}>{entry.title}</span>
      <span className={styles.avatarState} data-look={look}>{text}</span>
      <EntryActions entry={entry} look={look} />
      <DescendantTree entry={entry} compact />
    </li>
  );
}

export default function CallFocusAvatars({ groups, now }: { groups: FocusGroups; now: number }) {
  return (
    <>
      {groups.inCall.length > 0 && (
        <section className={styles.group} aria-label="In a call">
          <h2 className={styles.groupTitle}>In a call</h2>
          <ul className={styles.avatars}>{groups.inCall.map((e) => <Avatar key={e.key} entry={e} now={now} />)}</ul>
        </section>
      )}
      {groups.pinned.length > 0 && (
        <section className={styles.group} aria-label="Pinned">
          <h2 className={styles.groupTitle}>Pinned</h2>
          <ul className={styles.avatars}>{groups.pinned.map((e) => <Avatar key={e.key} entry={e} now={now} />)}</ul>
        </section>
      )}
    </>
  );
}
