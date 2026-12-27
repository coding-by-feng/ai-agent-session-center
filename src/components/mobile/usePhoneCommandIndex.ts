/**
 * usePhoneCommandIndex — this CLI's commands and skills (the Mac's `/api/commands`)
 * and the skill notes that rank them (favourites and abbreviations read through
 * the Mac, merged with this browser's own), for the phone's suggestion bar and
 * the Chat composer's list. Nothing is fetched until `wanted`: a box never typed
 * into asks for nothing (an opened session's list is warmed by useWarmCommands).
 *
 * Dec 27 2026: the last list kept on the phone shows at once (phoneCommands.ts), and the Mac's replaces it.
 */
import { useEffect, useMemo, useState } from 'react';
import type { CommandEntry } from '@/lib/commandIndex';
import { keptCommands, refreshPhoneCommands } from '@/lib/phoneCommands';
import { fetchPhoneSkillNotes, lastPhoneSkillNotes, mergeNotes } from '@/lib/phoneSuggestions';
import type { SkillNotes } from '@/lib/skillNotes';
import { useSkillNotesStore } from '@/stores/skillNotesStore';

type Cli = 'claude' | 'codex';

export interface PhoneCommands {
  entries: CommandEntry[];
  /** Nothing to show yet: no kept list, and the Mac hasn't answered. */
  loading: boolean;
  /** The Mac answered nothing, or couldn't be reached, and no list is kept. */
  failed: boolean;
}

const NONE: CommandEntry[] = [];
const NO_ANSWER: { key: string; entries: CommandEntry[] } = { key: '', entries: NONE };

export function usePhoneCommands(cli: Cli, projectPath: string | null | undefined, wanted: boolean): PhoneCommands {
  const key = `${cli}|${projectPath ?? ''}`;
  const [answer, setAnswer] = useState(NO_ANSWER);
  /** The key whose read got no answer, until the list is wanted again. */
  const [unanswered, setUnanswered] = useState<string | null>(null);
  const kept = useMemo(() => (wanted ? keptCommands(cli, projectPath) : null), [wanted, cli, projectPath]);

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void refreshPhoneCommands(cli, projectPath).then((entries) => {
      if (!live) return;
      // null: the Mac can't be reached and nothing is kept. What this screen shows stays.
      if (entries === null) setUnanswered(key);
      else setAnswer({ key, entries });
    });
    return () => {
      live = false;
      // Wanted again, a failure must not hide a list kept meanwhile.
      setUnanswered(null);
      setAnswer((was) => (was.entries.length === 0 ? NO_ANSWER : was));
    };
  }, [wanted, cli, projectPath, key]);

  const answered = answer.key === key;
  const entries = answered ? answer.entries : kept ?? NONE;
  const failed = entries.length === 0 && (answered || unanswered === key);
  return { entries, loading: entries.length === 0 && !failed, failed };
}

export function usePhoneCommandIndex(cli: Cli, projectPath: string | null, wanted: boolean): PhoneCommands & { notes: SkillNotes } {
  const localNotes = useSkillNotesStore((s) => s.notes);
  const [remoteNotes, setRemoteNotes] = useState<SkillNotes>(lastPhoneSkillNotes);
  const commands = usePhoneCommands(cli, projectPath, wanted);

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void fetchPhoneSkillNotes().then((notes) => {
      if (live) setRemoteNotes(notes);
    });
    return () => {
      live = false;
    };
  }, [wanted]);

  const notes = useMemo(() => mergeNotes(remoteNotes, localNotes), [remoteNotes, localNotes]);
  return { ...commands, notes };
}

/** After the session's own reads have started: the list is not needed before the first "/". */
export const WARM_DELAY_MS = 600;

/** An open session's list, fetched before the first "/" (Dec 27 2026). A shell (`cli` null) has none. */
export function useWarmCommands(cli: Cli | null, projectPath: string | null | undefined, on: boolean): void {
  useEffect(() => {
    if (!on || !cli) return undefined;
    const timer = setTimeout(() => {
      void refreshPhoneCommands(cli, projectPath);
      void fetchPhoneSkillNotes();
    }, WARM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [cli, projectPath, on]);
}
