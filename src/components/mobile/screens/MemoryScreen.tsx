/**
 * MemoryScreen — More → Your Mac → Memory (Dec 24 2026): what each session shared with this phone uses, and which ones
 * nobody has used for a while. The Mac's rule picks them (server/closeSuggestions.ts: never a busy, pinned, central,
 * asking or queued one) and is asked again right before closing.
 */
import { plainError } from '@/lib/requestJson';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, ConfirmSheet, EmptyState, ListRow, ListSection, Screen } from '../kit';
import ChoiceRow from './ChoiceRow';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import { useSessionStore } from '@/stores/sessionStore';
import { showToast } from '@/components/ui/ToastContainer';
import { sessionPath } from '@/lib/chat/phoneRoutes';
import {
  CLOSE_QUIET_CHOICES, closeReasonLabel, DEFAULT_CLOSE_QUIET_MINUTES, quietChoiceLabel, type CloseSuggestion,
} from '@/lib/closeSuggestions';
import { macRequest } from '@/lib/macSettings';
import { formatMemory } from '@/lib/memoryFormat';
import { killSessions } from '@/lib/roomKill';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import type { Session } from '@/types';
import styles from '@/styles/modules/mobile/AccountsPage.module.css';

const QUIET = CLOSE_QUIET_CHOICES.map((m) => ({ value: String(m), label: quietChoiceLabel(m) }));

interface Reading { bySession: Record<string, number>; suggestions: CloseSuggestion[] }

async function read(quietMinutes: string): Promise<Reading> {
  const a = await macRequest('GET', `/api/shared-session-memory?quietMinutes=${quietMinutes}`);
  return { bySession: (a.bySession ?? {}) as Reading['bySession'], suggestions: Array.isArray(a.suggestions) ? a.suggestions as CloseSuggestion[] : [] };
}

/** Never split between the number and its unit. */
const size = (bytes: number): string => formatMemory(bytes).replaceAll(' ', '\u00a0');
const count = (n: number): string => `${n} session${n === 1 ? '' : 's'}`;
const errorText = (e: unknown): string => plainError(e instanceof Error ? e.message : 'That didn’t work. Try again.');

/** Closes the ones the Mac still suggests; the others were used meanwhile. */
async function closeStillQuiet(asked: readonly Session[], quietMinutes: string): Promise<void> {
  const still = new Set((await read(quietMinutes)).suggestions.map((s) => s.sessionId));
  const targets = asked.filter((s) => still.has(s.sessionId));
  if (targets.length === 0) { showToast('Nothing closed: in use now', 'info'); return; }
  const { killed, failed } = await killSessions(targets);
  const kept = asked.length - targets.length;
  const tail = `${failed > 0 ? ` · ${failed} still running` : ''}${kept > 0 ? ` · kept ${kept} now in use` : ''}`;
  showToast(`Closed ${count(killed)}${tail}`, failed > 0 ? 'error' : 'success');
}

function MemoryList({ reading, quiet, onQuiet, reload }: { reading: Reading; quiet: string; onQuiet: (v: string) => void; reload: () => Promise<void> }) {
  const sessions = useSessionStore((s) => s.sessions);
  const push = usePhoneNavStore((s) => s.push);
  const [asking, setAsking] = useState<Session[] | null>(null);
  const [busy, setBusy] = useState(false);
  const { bySession } = reading;
  const reasons = useMemo(() => new Map(reading.suggestions.map((s) => [s.sessionId, closeReasonLabel(s)])), [reading]);
  const rows = useMemo(
    () => [...sessions.values()].filter((s) => s.status !== 'ended' && (bySession[s.sessionId] || reasons.has(s.sessionId)))
      .sort((a, b) => (bySession[b.sessionId] ?? 0) - (bySession[a.sessionId] ?? 0)),
    [sessions, bySession, reasons],
  );
  const quietOnes = rows.filter((s) => reasons.has(s.sessionId));
  const others = rows.filter((s) => !reasons.has(s.sessionId));
  const uses = (list: readonly Session[]): string => size(list.reduce((n, s) => n + (bySession[s.sessionId] ?? 0), 0));
  const memory = (s: Session): string | undefined => (bySession[s.sessionId] ? size(bySession[s.sessionId]) : undefined);

  const close = async () => {
    if (!asking) return;
    setBusy(true);
    try { await closeStillQuiet(asking, quiet); } catch (e) { showToast(errorText(e), 'error'); }
    await reload();
    setBusy(false);
    setAsking(null);
  };

  return (
    <>
      <ListSection header="Sessions to close" footer={quietOnes.length === 0 ? 'None: every session is in use, protected or was used lately.' : undefined}>
        <ChoiceRow title="Quiet for" choices={QUIET} value={quiet} onChoose={onQuiet} />
        {quietOnes.map((s) => (
          <ListRow
            key={s.sessionId}
            title={sessionDisplayTitle(s)}
            subtitle={[reasons.get(s.sessionId), memory(s)].filter(Boolean).join(' · ')}
            trailing={<Button small className={styles.outline} aria-label={`Close ${sessionDisplayTitle(s)}`} onClick={() => setAsking([s])}>Close</Button>}
          />
        ))}
        {quietOnes.length > 1 && <ListRow title={`Close all ${quietOnes.length}`} value={uses(quietOnes)} destructive onClick={() => setAsking(quietOnes)} />}
      </ListSection>
      {others.length > 0 && (
        <ListSection header="In use">
          {others.map((s) => (
            <ListRow key={s.sessionId} title={sessionDisplayTitle(s)} value={memory(s)} chevron onClick={() => push(sessionPath(s.sessionId))} />
          ))}
        </ListSection>
      )}
      <ConfirmSheet
        open={asking !== null}
        title={asking?.length === 1 ? `Close ${sessionDisplayTitle(asking[0])}?` : `Close ${count(asking?.length ?? 0)}?`}
        message={asking?.length === 1 ? 'Its agent ends. You can resume it from History.' : 'Their agents end. You can resume them from History.'}
        confirmLabel="Close"
        danger
        busy={busy}
        onConfirm={() => void close()}
        onCancel={() => setAsking(null)}
      />
    </>
  );
}

export default function MemoryScreen() {
  const pop = usePhoneNavStore((s) => s.pop);
  const [quiet, setQuiet] = useState(String(DEFAULT_CLOSE_QUIET_MINUTES));
  const [reading, setReading] = useState<Reading | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => read(quiet).then((r) => { setReading(r); setError(null); }, (e: unknown) => setError(errorText(e))), [quiet]);
  useEffect(() => { void load(); }, [load]);
  return (
    <Screen title="Memory" onBack={pop} backLabel="Back to More" testId="phone-memory">
      {error && <EmptyState title="Couldn’t read memory use" message={error} action={<Button onClick={() => void load()}>Try again</Button>} />}
      {!error && (reading ? <MemoryList reading={reading} quiet={quiet} onQuiet={setQuiet} reload={load} /> : <EmptyState live title="Reading…" />)}
    </Screen>
  );
}
