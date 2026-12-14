/**
 * ComposerSuggestions — the commands and skills a `/prefix` matches, listed just
 * above the Chat box (Oct 21 2026: typing `/krt-wor` mid-prompt listed nothing).
 *
 *   ♥ /krt-work    Work the requirement queue…
 *     /krt-update  Read or change an existing item…
 *   ┌───────────────────────────────────────────┐
 *   │ /krt-wor▌ take EE-86                       │
 *
 * - The fragment is the word before the caret (`parseTrigger`), so it works mid-prompt.
 * - `/` lists commands and skills on both CLIs, each by its own token (a Codex skill
 *   goes in as `$name`); `$` lists skills on Codex only (`chatSuggestionKinds`).
 * - Ranked like the suggestion bar (`rankSuggestions`: favourites, prefix, A–Z).
 * - In the footer's flow, not floating: the footer clips overflow.
 * - Rows keep the box's focus, so the keyboard stays up. Escape closes the list
 *   for the fragment under the caret.
 * - The caret is followed HERE, never in the Composer: a caret update in the box's
 *   owner re-renders it between the browser's input listeners, before React's own
 *   onChange, and the controlled value snaps back (every keystroke was lost).
 */
import { useEffect, useRef, useState } from 'react';
import { parseTrigger } from '@/lib/autocompleteTrigger';
import { entryToken } from '@/lib/commandIndex';
import { chatSuggestionKinds, insertSuggestion, rankSuggestions } from '@/lib/phoneSuggestions';
import { pickerSheetFor } from '@/lib/chat/composerAction';
import { usePhoneCommandIndex } from '../usePhoneCommandIndex';
import { useTextareaCaret } from '../useTextareaCaret';
import styles from '@/styles/modules/mobile/Composer.module.css';

export interface ComposerSuggestionsProps {
  cli: 'claude' | 'codex';
  projectPath: string | null;
  /** The box's text and the box itself (its caret decides the fragment). */
  text: string;
  textarea: HTMLTextAreaElement | null;
  disabled: boolean;
  onChange: (next: string) => void;
  /** /model or /effort was picked: its sheet sends it; `text` is the box without the fragment. */
  onPicker: (focus: 'model' | 'effort', text: string) => void;
}

export default function ComposerSuggestions({ cli, projectPath, text, textarea, disabled, onChange, onPicker }: ComposerSuggestionsProps) {
  const { focused, caret, moveCaret } = useTextareaCaret(textarea);
  /** Where the fragment Escape closed the list starts; a fragment elsewhere lists again. */
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const pos = Math.min(caret ?? text.length, text.length);
  const raw = focused && !disabled ? parseTrigger(text, pos) : null;
  const kinds = raw ? chatSuggestionKinds(raw.type, cli) : null;
  const live = raw && kinds ? raw : null;
  if (dismissedAt !== null && live?.triggerStart !== dismissedAt) setDismissedAt(null);
  const trigger = live && live.triggerStart !== dismissedAt ? live : null;

  const { entries, notes } = usePhoneCommandIndex(cli, projectPath, !!live);
  // Worked out each render: a filter and sort over a few hundred entries, and a useMemo
  // here can't be kept by the compiler (the Escape reset above sets state while rendering).
  const byToken = new Map(entries.map((e) => [entryToken(e), e]));
  // Every match, like the terminal's `/` list (Dec 10 2026: it stopped at 12); the box scrolls.
  const matches = trigger && kinds ? rankSuggestions(entries, trigger.query, kinds, notes, Number.POSITIVE_INFINITY) : [];
  const start = trigger?.triggerStart ?? null;
  const showing = start !== null && matches.length > 0;

  // The highlighted row (Dec 10 2026): ↑/↓ move it, Tab or Enter picks it. A new fragment or query starts at the top.
  const listKey = trigger ? `${trigger.triggerStart}:${trigger.query}` : null;
  const [activeFor, setActiveFor] = useState<{ key: string | null; index: number }>({ key: null, index: 0 });
  const activeIndex = showing && activeFor.key === listKey ? Math.min(activeFor.index, matches.length - 1) : 0;
  const listRef = useRef<HTMLUListElement>(null);

  const pick = (token: string) => {
    const entry = byToken.get(token);
    if (!entry || start === null) return;
    const picker = pickerSheetFor(entry);
    if (picker) {
      onPicker(picker, text.slice(0, start) + text.slice(pos));
      return;
    }
    const next = insertSuggestion(text, pos, token, start);
    onChange(next.text);
    moveCaret(next.caret);
    setTimeout(() => {
      textarea?.focus();
      textarea?.setSelectionRange(next.caret, next.caret);
    }, 0);
  };

  // The box's keys while the list shows. A native listener on the box runs before the Composer's React onKeyDown,
  // so a key taken here (preventDefault) never also becomes a new line. Modified keys (⌘↩ sends, ⇧↩) and IME
  // composition stay the box's.
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    onKeyRef.current = (e: KeyboardEvent) => {
      if (start === null || matches.length === 0) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissedAt(start);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = matches.length;
        setActiveFor({ key: listKey, index: (activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + n) % n });
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pick(matches[activeIndex].token);
      }
    };
  });
  useEffect(() => {
    if (!textarea || !showing) return;
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e);
    textarea.addEventListener('keydown', onKey);
    return () => textarea.removeEventListener('keydown', onKey);
  }, [textarea, showing]);
  // Keep the highlighted row in view as ↑/↓ scroll the list.
  useEffect(() => {
    if (!showing) return;
    const row = listRef.current?.children[activeIndex] as HTMLElement | undefined;
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [showing, activeIndex]);

  if (!showing || start === null) return null;

  return (
    <section className={styles.suggestions} aria-label="Matching commands and skills" data-testid="composer-suggestions">
      <ul className={styles.suggestionList} ref={listRef}>
        {matches.map((s, i) => {
          const description = byToken.get(s.token)?.description;
          return (
            <li key={s.token}>
              <button
                type="button"
                className={styles.suggestion}
                aria-current={i === activeIndex ? 'true' : undefined}
                data-active={i === activeIndex || undefined}
                // Keep the box's focus (and the keyboard) where it is.
                onMouseDown={(e) => e.preventDefault()}
                // The pointer and the keys share one highlight, so two rows never look chosen.
                onMouseMove={() => { if (i !== activeIndex) setActiveFor({ key: listKey, index: i }); }}
                onClick={() => pick(s.token)}
              >
                {s.fav && <span className={styles.suggestionFav} aria-label="favourite">♥</span>}
                <span className={styles.suggestionToken}>{s.token}</span>
                {description && <span className={styles.suggestionDesc}>{description}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
