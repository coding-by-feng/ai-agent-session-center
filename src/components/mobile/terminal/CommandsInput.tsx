/**
 * CommandsInput — under the Commands tab's shell (Dec 24 2026): Esc, Tab, ↑, ↓ and ^C above the line to run, all in
 * reach at once. Run on an empty line is a plain Enter, for a program that waits for one. A key never takes focus from the line, so the keyboard stays up.
 */
import type { FormEvent, ReactNode } from 'react';
import { ArrowKey } from '../chat/chatIcons';
import styles from '@/styles/modules/mobile/PhoneTerminal.module.css';

const KEYS: ReadonlyArray<{ name: string; face: ReactNode; send: string }> = [
  { name: 'Escape', face: 'Esc', send: '\x1b' },
  { name: 'Tab', face: 'Tab', send: '\t' },
  { name: 'Up arrow', face: <ArrowKey direction="up" />, send: '\x1b[A' },
  { name: 'Down arrow', face: <ArrowKey direction="down" />, send: '\x1b[B' },
  { name: 'Control C, stop it', face: '⌃C', send: '\x03' },
];

export interface CommandsInputProps {
  folder: string;
  value: string;
  onChange: (value: string) => void;
  onKey: (bytes: string) => void;
  onRun: () => void;
  disabled: boolean;
  sending: boolean;
}

export default function CommandsInput({ folder, value, onChange, onKey, onRun, disabled, sending }: CommandsInputProps) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onRun();
  };
  return (
    <>
      <div className={styles.commandKeys} role="group" aria-label="Terminal keys">
        {KEYS.map((key) => (
          <button
            key={key.name}
            type="button"
            className={styles.commandKey}
            aria-label={key.name}
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onKey(key.send)}
          >
            {key.face}
          </button>
        ))}
      </div>
      <form className={styles.commandLine} onSubmit={submit}>
        <input
          className={styles.commandInput}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={folder ? `Run in ${folder}…` : 'Run a command…'}
          aria-label="Command"
          disabled={disabled}
          enterKeyHint="go"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className={styles.commandRun} disabled={disabled || sending} aria-busy={sending || undefined}>
          Run
        </button>
      </form>
    </>
  );
}
