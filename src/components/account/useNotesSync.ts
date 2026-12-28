/** Skill notes as the User Center acts on them: which account they sync with, and one action at a time. */
import { useState } from 'react';
import { bindingKey, type CloudSession } from '@/components/resources/cloud/cloudSession';
import { useSkillNotesStore } from '@/stores/skillNotesStore';
import { reason } from './words';

export function useNotesSync(session: CloudSession) {
  const notes = useSkillNotesStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connected = bindingKey(session.status.connection);
  const mine = connected !== '' && bindingKey(notes.connection) === connected;
  /** Resolves to whether it worked. */
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    if (!notes.ready || busy) return false;
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      setError(reason(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return {
    notes, busy, error, run,
    /** `synced` with this account, with `other`, or only here. */
    where: notes.identity === null ? 'local' as const
      : bindingKey(notes.identity) === connected ? 'synced' as const : 'other' as const,
    canStart: notes.ready && mine && !busy && session.status.state === 'connected' && !session.changed,
  };
}

export type NotesSync = ReturnType<typeof useNotesSync>;
