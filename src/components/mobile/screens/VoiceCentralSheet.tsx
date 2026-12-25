/**
 * VoiceCentralSheet — Sessions ⋯ → "Who answers calls" (Dec 19 2026, plan D15): pick which Global session
 * answers Call AASC. A paired phone lists only Global sessions shared with it; the choice is the Mac's one
 * setting (Settings → Voice there shows the same).
 *
 *   Who answers calls
 *   ✓ Global · agent-manager           running
 *     Global · second-brain            not running
 *
 * With `call` (Dec 26 2026) it is what Call AASC opens when several run: "Call which Global?", the running ones only.
 * A pick is saved as the one that answers, then the call starts; a pick that can't be saved starts none.
 */
import { useEffect, useState } from 'react';
import { EmptyState, ListRow, ListSection, Sheet } from '../kit';
import { chooseVoiceCentral, fetchVoiceCentrals, type VoiceCentralChoices } from '@/lib/voice/voiceCentrals';
import { showToast } from '@/components/ui/ToastContainer';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Call mode: what the Mac just answered, and what starts the call. */
  call?: { choices: VoiceCentralChoices; start: () => void };
}

export default function VoiceCentralSheet({ open, onClose, call }: Props) {
  // undefined: still reading; null: the Mac couldn't say (an older Mac, or offline).
  const [choices, setChoices] = useState<VoiceCentralChoices | null | undefined>(call?.choices);
  const [saving, setSaving] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open || call) return;
    let live = true;
    void fetchVoiceCentrals().then((c) => { if (live) setChoices(c); });
    return () => { live = false; };
  }, [open, attempt, call]);

  const pick = async (centralId: string) => {
    setSaving(centralId);
    try {
      if (choices?.chosen !== centralId) await chooseVoiceCentral(centralId);
      setChoices((c) => (c ? { ...c, chosen: centralId } : c));
      if (!call) showToast('Calls go to this session now', 'success');
      onClose();
      call?.start();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Couldn’t save the choice', 'error');
    } finally {
      setSaving(null);
    }
  };

  const shown = choices ? (call ? choices.centrals.filter((c) => c.running) : choices.centrals) : [];
  return (
    <Sheet open={open} onClose={onClose} title={call ? 'Call which Global?' : 'Who answers calls'} detents={['medium']}>
      {choices === undefined ? (
        <EmptyState live title="Reading your Mac…" />
      ) : choices === null ? (
        <ListSection footer="Update AASC on your Mac if this keeps happening.">
          <ListRow title="Couldn’t read this from your Mac" value="Try again" onClick={() => { setChoices(undefined); setAttempt((n) => n + 1); }} />
        </ListSection>
      ) : shown.length === 0 ? (
        <ListSection footer="Start a Global session on your Mac and share it with this phone (📡 on its card).">
          <ListRow title="No Global session to choose" />
        </ListSection>
      ) : (
        <ListSection footer={call ? undefined : 'Call AASC talks to the session you pick. A paired phone sees only shared ones.'}>
          {shown.map((c) => (
            <ListRow
              key={c.centralId}
              title={c.title}
              subtitle={call ? undefined : c.running ? 'Running' : 'Not running: start it on your Mac'}
              value={saving === c.centralId ? (call ? 'Calling…' : 'Saving…') : choices.chosen === c.centralId ? (call ? 'Last chosen' : '✓ Answers calls') : undefined}
              onClick={(!call && choices.chosen === c.centralId) || saving !== null ? undefined : () => void pick(c.centralId)}
            />
          ))}
        </ListSection>
      )}
    </Sheet>
  );
}
