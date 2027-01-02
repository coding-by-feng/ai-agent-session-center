/**
 * ChatStartCard — the Formatted view of a new agent session before its first prompt (Dec 11 2026).
 *
 * It replaces the raw terminal dump (ChatTerminalStart) for a Claude or Codex session with no messages yet:
 * the agent, its version and folder (read from the CLI's banner, cliBanner.ts, else the session's own
 * fields), whether it is ready, and a start-up failure as an error with a Restart button. Shells, and
 * sessions whose transcript is still being found, keep ChatTerminalStart: there the terminal is the content.
 * The terminal stays one tap away (Open Terminal).
 */
import { useState } from 'react';
import { Button } from '../kit';
import { TerminalIcon } from './chatIcons';
import styles from '@/styles/modules/mobile/Chat.module.css';

export interface ChatStartCardProps {
  agent: string;
  version: string | null;
  folder: string | null;
  /** `starting`: the CLI has not shown its banner yet (or is still connecting). */
  state: 'starting' | 'ready';
  /** A start-up failure, and what AASC already did about it. */
  error: { line: string; note: string | null } | null;
  onTerminal: () => void;
  /** Restart the session; resolves to an error message, or null when it went through. */
  onRestart: () => Promise<string | null>;
}

export default function ChatStartCard({ agent, version, folder, state, error, onTerminal, onRestart }: ChatStartCardProps) {
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);

  const restart = async () => {
    setRestarting(true);
    setRestartError(null);
    const failure = await onRestart();
    setRestarting(false);
    setRestartError(failure);
  };

  return (
    <div className={styles.startCard} data-testid="chat-start-card">
      <div className={styles.startCardHead}>
        <span className={styles.startCardAgent}>{agent}</span>
        {version && <span className={styles.startCardVersion}>v{version}</span>}
      </div>
      {folder && <p className={styles.startCardFolder} title={folder}><bdi dir="ltr">{folder}</bdi></p>}

      {error ? (
        <div className={styles.startCardError} role="alert">
          <p className={styles.startCardErrorTitle}>{agent} couldn’t start</p>
          <p className={styles.startCardErrorLine}>{error.line}</p>
          {error.note && <p className={styles.startCardErrorNote}>{error.note}</p>}
          {restartError && <p className={styles.startCardErrorNote}>{restartError}</p>}
          <div className={styles.startCardActions}>
            <Button variant="primary" small onClick={() => void restart()} loading={restarting} loadingLabel="Restarting">
              Restart session
            </Button>
            <Button variant="plain" small icon={<TerminalIcon />} onClick={onTerminal}>Open Terminal</Button>
          </div>
        </div>
      ) : (
        <div className={styles.startCardStatus}>
          <span
            className={state === 'ready' ? styles.startCardDotReady : styles.startCardDotStarting}
            aria-hidden="true"
          />
          <span className={styles.startCardStatusText} role="status">
            {state === 'ready' ? 'Ready. Send a prompt below.' : `Starting ${agent}…`}
          </span>
          <Button variant="plain" small icon={<TerminalIcon />} onClick={onTerminal}>Open Terminal</Button>
        </div>
      )}
    </div>
  );
}
