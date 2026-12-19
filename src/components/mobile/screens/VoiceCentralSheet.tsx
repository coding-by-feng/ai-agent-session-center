/**
 * VoiceCentralSheet — Sessions ⋯ → "Who answers calls" (Dec 19 2026, plan D15): pick which Global session
 * answers Call AASC. A paired phone lists only Global sessions shared with it; the choice is the Mac's one
 * setting (Settings → Voice there shows the same).
 *
 *   Who answers calls
 *   ✓ Global · agent-manager           running
 *     Global · second-brain            not running
 */
import { useEffect, useState } from 'react';
import { EmptyState, ListRow, ListSection, Sheet } from '../kit';
import { chooseVoiceCentral, fetchVoiceCentrals, type VoiceCentralChoices } from '@/lib/voice/voiceCentrals';
import { showToast } from '@/components/ui/ToastContainer';

export default function VoiceCentralSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  // undefined: still reading; null: the Mac couldn't say (an older Mac, or offline).
  const [choices, setChoices] = useState<VoiceCentralChoices | null | undefined>(undefined);
  const [saving, setSaving] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void fetchVoiceCentrals().then((c) => { if (live) setChoices(c); });
    return () => { live = false; };
  }, [open, attempt]);

  const pick = async (centralId: string) => {
    setSaving(centralId);
    try {
      await chooseVoiceCentral(centralId);
      setChoices((c) => (c ? { ...c, chosen: centralId } : c));
      showToast('Calls go to this session now', 'success');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Couldn’t save the choice', 'error');
    } finally {
      setSaving(null);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Who answers calls" detents={['medium']}>
      {choices === undefined ? (
        <EmptyState live title="Reading your Mac…" />
      ) : choices === null ? (
        <ListSection footer="Update AASC on your Mac if this keeps happening.">
          <ListRow title="Couldn’t read this from your Mac" value="Try again" onClick={() => { setChoices(undefined); setAttempt((n) => n + 1); }} />
        </ListSection>
      ) : choices.centrals.length === 0 ? (
        <ListSection footer="Start a Global session on your Mac and share it with this phone (📡 on its card).">
          <ListRow title="No Global session to choose" />
        </ListSection>
      ) : (
        <ListSection footer="Call AASC talks to the session you pick. A paired phone sees only shared ones.">
          {choices.centrals.map((c) => (
            <ListRow
              key={c.centralId}
              title={c.title}
              subtitle={c.running ? 'Running' : 'Not running: start it on your Mac'}
              value={choices.chosen === c.centralId ? '✓ Answers calls' : saving === c.centralId ? 'Saving…' : undefined}
              onClick={choices.chosen === c.centralId || saving !== null ? undefined : () => void pick(c.centralId)}
            />
          ))}
        </ListSection>
      )}
    </Sheet>
  );
}
