/**
 * SessionCommands — the session screen's Commands tab (Dec 24 2026): the same plain shell as COMMANDS on the Mac, in
 * the project's folder. In the app it needs Full control (FullControlGate). A session with no shell gets one when the
 * tab opens, once: a shell the person ended stays ended until they start another.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@/types';
import { Button, EmptyState } from '../kit';
import { FullControlGate } from '../FullControlCard';
import { PhoneTerminalView } from './SessionTerminal';
import { useWsStore } from '@/stores/wsStore';
import { useFullControlStore } from '@/stores/fullControlStore';
import styles from '@/styles/modules/mobile/PhoneTerminal.module.css';

async function startShell(sessionId: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/reconnect-ops-terminal`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    return body?.error || `Couldn’t start a shell (HTTP ${res.status})`;
  } catch {
    return 'Couldn’t reach the Mac. Check the connection and try again.';
  }
}

function Shell({ session }: { session: Session }) {
  const ws = useWsStore((s) => s.client?.getRawSocket() ?? null);
  const refresh = useFullControlStore((s) => s.refresh);
  const { sessionId } = session;
  const terminalId = session.opsTerminalId ?? null;
  const [phase, setPhase] = useState<'starting' | 'idle'>('idle');
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const start = useCallback(async () => {
    setPhase('starting');
    setError(null);
    setError(await startShell(sessionId));
    setPhase('idle');
  }, [sessionId]);

  useEffect(() => {
    if (terminalId || started.current) return;
    started.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- starts the shell the tab is for; the state is that request's
    void start();
  }, [terminalId, start]);

  if (!terminalId) {
    return (
      <div className={styles.segment}>
        {phase === 'starting'
          ? <EmptyState live title="Starting a shell…" />
          : <EmptyState title={error ? 'No shell' : 'The shell ended'} message={error ?? undefined} action={<Button variant="primary" onClick={() => void start()}>Start a shell</Button>} />}
      </div>
    );
  }
  return (
    <PhoneTerminalView
      key={terminalId}
      ws={ws}
      session={session}
      terminalId={terminalId}
      controlSessionId={null}
      shell
      onReconnect={() => void start()}
      onClosed={() => void refresh()}
    />
  );
}

export default function SessionCommands({ session }: { session: Session }) {
  return <FullControlGate><Shell session={session} /></FullControlGate>;
}
