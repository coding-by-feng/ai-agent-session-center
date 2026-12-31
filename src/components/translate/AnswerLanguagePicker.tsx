/**
 * AnswerLanguagePicker — the language AI popups answer in: up to two buttons, and More for every other one.
 *
 *   Answer in  (English) (✓ 简体中文) (More ▾)
 *
 * One control in three places: the popup on selected text, the phone's Ask AI sheet and Settings › Translation. More
 * opens in place, not as a floating list, so it can't leave the window or fall behind the popup it belongs to.
 */
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { cleanLanguage, searchLanguages } from '@/lib/answerLanguages';
import { useAnswerLanguage, useSettingsStore } from '@/stores/settingsStore';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/AnswerLanguagePicker.module.css';

interface AnswerLanguagePickerProps {
  disabled?: boolean;
  /** A finger's sizes: the phone's sheet and settings. */
  touch?: boolean;
  /** False where the heading above already says it (Settings). */
  showLabel?: boolean;
}

export default function AnswerLanguagePicker({ disabled = false, touch = false, showLabel = true }: AnswerLanguagePickerProps) {
  const t = useT();
  const { languages, selected } = useAnswerLanguage();
  const pick = useSettingsStore((s) => s.setAnswerLanguage);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLUListElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  const listId = useId();

  const typed = cleanLanguage(query);
  const found = searchLanguages(query);
  const exact = found.some((l) => [l.name, l.english].some((n) => n.toLowerCase() === typed.toLowerCase()));

  const close = (): void => {
    setOpen(false);
    setQuery('');
  };
  const choose = (name: string): void => {
    pick(name);
    close();
    moreRef.current?.focus();
  };

  const rows = (): HTMLButtonElement[] => [...(listRef.current?.querySelectorAll('button') ?? [])];
  const onFinderKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    // An input method is still composing: its Enter, Escape and arrows are its own.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      // Only the list: the popup's own Escape is a listener on the document.
      e.preventDefault();
      e.nativeEvent.stopImmediatePropagation();
      e.stopPropagation();
      close();
      moreRef.current?.focus();
      return;
    }
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      if (typed) choose(found[0]?.name ?? typed);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? Math.min(all.length - 1, at + 1) : at - 1;
    if (next < 0) e.currentTarget.querySelector('input')?.focus();
    else all[next]?.focus();
  };

  return (
    <div className={styles.picker} data-touch={touch || undefined}>
      <div className={styles.row} role="group" aria-labelledby={showLabel ? labelId : undefined} aria-label={showLabel ? undefined : t('popup.answerIn')}>
        {showLabel && <span id={labelId} className={styles.label}>{t('popup.answerIn')}</span>}
        {languages.map((name) => (
          <button
            key={name}
            type="button"
            className={styles.chip}
            aria-pressed={name === selected}
            disabled={disabled}
            title={name}
            onClick={() => pick(name)}
          >
            {name === selected && <span className={styles.tick} aria-hidden="true">✓</span>}
            <bdi className={styles.name}>{name}</bdi>
          </button>
        ))}
        <button
          ref={moreRef}
          type="button"
          className={`${styles.chip} ${styles.more}`}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label={t('popup.more.label')}
          disabled={disabled}
          onClick={() => (open ? close() : setOpen(true))}
        >
          {t('popup.more')}
          <span className={styles.caret} data-open={open || undefined} aria-hidden="true">▾</span>
        </button>
      </div>
      {open && (
        <div id={listId} className={styles.finder} onKeyDown={onFinderKey}>
          <input
            className={styles.search}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('popup.findLanguage')}
            aria-label={t('popup.findLanguage')}
            // A finger opening the list wants to see it, not the keyboard over it.
            autoFocus={!touch}
            autoComplete="off"
            spellCheck={false}
            maxLength={64}
          />
          <ul ref={listRef} className={styles.list}>
            {found.map((l) => (
              <li key={l.tag}>
                <button type="button" className={styles.option} aria-pressed={l.name === selected} onClick={() => choose(l.name)}>
                  <bdi className={styles.name}>{l.name}</bdi>
                  {l.english !== l.name && <span className={styles.english}>{l.english}</span>}
                </button>
              </li>
            ))}
            {typed && !exact && (
              <li>
                <button type="button" className={styles.option} onClick={() => choose(typed)}>
                  <span className={styles.name}>{t('popup.useTyped', { language: typed })}</span>
                </button>
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
