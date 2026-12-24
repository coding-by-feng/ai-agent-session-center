/**
 * PhoneSkillNotes — the Notes tab of a skill or command on the phone (Dec 24 2026). The notes live in the Mac's AASC
 * window, so the phone asks that window to change them (POST /api/skill-notes/ops, server/skillNoteOpsRouter.ts) and
 * reads what the Mac synced to the account. Command files for an abbreviation are made on the Mac.
 */
import { useEffect, useState, type FormEvent } from 'react';
import type { ResourceSummary } from '@/types/resources';
import type { SkillNoteChange, SkillNoteSeen } from '@/types/skillNoteOps';
import { fetchPhoneSkillNotes, resetPhoneSkillNotesCache } from '@/lib/phoneSuggestions';
import { MAX_TAGS, normalizeTag, resourceNoteKey, type SkillNotes } from '@/lib/skillNotes';
import Button from '@/components/ui/Button';
import Field from '@/components/ui/Field';
import TextInput from '@/components/ui/TextInput';
import styles from '@/styles/modules/SkillNotes.module.css';

const REFUSALS: Record<string, string> = {
  'no-writer': 'Open the AASC app on your Mac, then try again.',
  'not-ready': 'AASC on your Mac is still loading its notes. Try again.',
  changed: 'This note is different on your Mac. Change it there.',
  'abbr-format': 'Use letters, numbers, - and _.',
  'abbr-taken': 'Another skill has that abbreviation.',
  'abbr-shadows': 'A skill or command already has that name.',
  'bad-tags': 'One of the tags can’t be used.',
};

/** Undefined once the Mac did it; otherwise what to say. */
async function change(key: string, set: SkillNoteChange, seen: SkillNoteSeen): Promise<string | undefined> {
  const at = key.indexOf(':');
  let res: Response;
  try {
    res = await fetch('/api/skill-notes/ops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent: key.slice(0, at), name: key.slice(at + 1), set, seen }),
    });
  } catch {
    return 'Couldn’t reach your Mac. Try again.';
  }
  const body = await res.json().catch(() => null) as { applied?: boolean; error?: string } | null;
  if (res.ok) return body?.applied ? undefined : 'Your Mac hasn’t answered yet. It may still save it.';
  return REFUSALS[body?.error ?? ''] ?? 'Your Mac couldn’t save that.';
}

const wordsOf = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map(normalizeTag))]
  .filter((t): t is string => !!t).slice(0, MAX_TAGS);

function Editor({ noteKey, notes }: { noteKey: string; notes: SkillNotes }) {
  const note = notes[noteKey];
  // What the Mac holds as far as this phone knows; a save moves it on.
  const [seen, setSeen] = useState({ fav: note?.fav ?? false, tags: note?.tags ?? [], abbr: note?.abbr || null });
  const [fav, setFav] = useState(note?.fav ?? false);
  const [tags, setTags] = useState((note?.tags ?? []).join(' '));
  const [abbr, setAbbr] = useState(note?.abbr ?? '');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ error: boolean; text: string } | null>(null);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const next = { fav, tags: wordsOf(tags), abbr: abbr.trim().toLowerCase() || null };
    const set: SkillNoteChange = {
      ...(next.fav !== seen.fav ? { fav: next.fav } : {}),
      ...(next.tags.join(' ') !== seen.tags.join(' ') ? { tags: next.tags } : {}),
      ...(next.abbr !== seen.abbr ? { abbr: next.abbr } : {}),
    };
    if (Object.keys(set).length === 0) return;
    setBusy(true);
    const problem = await change(noteKey, set, { tags: seen.tags, abbr: seen.abbr });
    setBusy(false);
    setSaid(problem ? { error: true, text: problem } : { error: false, text: 'Saved on your Mac.' });
    if (!problem) {
      setSeen(next);
      resetPhoneSkillNotesCache();
    }
  };
  return (
    <form className={styles.phoneForm} onSubmit={(e) => void save(e)}>
      <label className={styles.phoneCheck}>
        <input type="checkbox" checked={fav} onChange={(e) => setFav(e.target.checked)} />
        Favourite
      </label>
      <Field label="Tags" className={styles.phoneField}>
        <TextInput value={tags} autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(e) => setTags(e.target.value)} />
      </Field>
      <Field label="Abbreviation" className={styles.phoneField}>
        <TextInput value={abbr} autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(e) => setAbbr(e.target.value)} />
      </Field>
      <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
      {said && <p role={said.error ? 'alert' : 'status'}>{said.text}</p>}
    </form>
  );
}

export default function PhoneSkillNotes({ resource }: { resource: ResourceSummary }) {
  const key = resourceNoteKey(resource);
  const [notes, setNotes] = useState<SkillNotes | null>(null);
  useEffect(() => {
    let live = true;
    void fetchPhoneSkillNotes().then((n) => { if (live) setNotes(n); });
    return () => { live = false; };
  }, []);
  return notes ? <Editor key={key} noteKey={key} notes={notes} /> : <p>Loading…</p>;
}
