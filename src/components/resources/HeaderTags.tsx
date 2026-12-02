/**
 * HeaderTags — a skill's or command's tags in its detail header (Dec 2 2026, by request): `#tag` chips with ✕,
 * and ＋ Tag that opens a field suggesting the tags already in use. The same note and store as the NOTES tab
 * (src/stores/skillNotesStore.ts), so list chips, Filters → tags and cloud sync follow. Shows the item's own
 * note, like NOTES: that is what adding and removing change.
 */
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSkillNotesStore } from '@/stores/skillNotesStore';
import { MAX_TAGS, MAX_TAG_CHARS, isNotable, resourceNoteKey, tagsInUse } from '@/lib/skillNotes';
import type { ResourceSummary } from '@/types/resources';
import styles from '@/styles/modules/Resources.module.css';

const NO_TAGS: readonly string[] = [];

export default function HeaderTags({ resource }: { resource: Pick<ResourceSummary, 'agent' | 'type' | 'name' | 'origin' | 'pluginName'> }) {
  const notable = isNotable(resource);
  const key = notable ? resourceNoteKey(resource) : '';
  const notes = useSkillNotesStore((s) => s.notes);
  const ready = useSkillNotesStore((s) => s.ready);
  const tags = (notable && notes[key]?.tags) || NO_TAGS;
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const suggestions = useMemo(() => tagsInUse(notes).map((t) => t.tag).filter((t) => !tags.includes(t)), [notes, tags]);
  useEffect(() => { if (adding) inputRef.current?.focus(); }, [adding]);

  if (!notable) return null;
  const full = tags.length >= MAX_TAGS;

  const close = () => {
    setAdding(false);
    setDraft('');
    requestAnimationFrame(() => addRef.current?.focus());
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) { close(); return; }
    useSkillNotesStore.getState().addTag(key, draft);
    setDraft('');
  };

  return (
    <div className={styles.variantRow}>
      <span className={styles.fieldLabel}>Tags</span>
      {tags.length > 0 && (
        <ul className={styles.headerTags} aria-label="Tags">
          {tags.map((t) => (
            <li key={t} className={styles.headerTag}>
              <span>#{t}</span>
              <button
                type="button"
                className={styles.headerTagRemove}
                disabled={!ready}
                aria-label={`Remove tag ${t}`}
                title={`Remove tag ${t}`}
                onClick={() => useSkillNotesStore.getState().removeTag(key, t)}
              >
                <span aria-hidden="true">✕</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form className={styles.headerTagForm} onSubmit={submit}>
          <input
            ref={inputRef}
            className={styles.headerTagInput}
            aria-label="Add a tag"
            list={listId}
            value={draft}
            maxLength={MAX_TAG_CHARS}
            disabled={!ready || full}
            placeholder={full ? `At most ${MAX_TAGS} tags` : 'Add a tag…'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}
            onBlur={() => { if (!draft.trim()) close(); }}
          />
          <datalist id={listId}>
            {suggestions.map((t) => <option key={t} value={t} />)}
          </datalist>
        </form>
      ) : (
        <button
          ref={addRef}
          type="button"
          className={styles.chipButton}
          disabled={!ready || full}
          title={full ? `At most ${MAX_TAGS} tags` : 'Add a tag'}
          onClick={() => setAdding(true)}
        >
          ＋ Tag
        </button>
      )}
    </div>
  );
}
