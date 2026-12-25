/**
 * TerminalHistorySection — Settings → ADVANCED "Terminal history": how much a terminal gets back after a reload (the
 * server's replay buffer, MB) and how much an open one keeps (xterm's scrollback, lines). Two dropdowns; Custom… shows
 * a box. The store clamps both.
 */
import { useEffect, useRef, useState } from 'react';
import Select from '@/components/ui/Select';
import { useSettingsStore } from '@/stores/settingsStore';
import { MAX_TERMINAL_SCROLLBACK_LINES, MIN_TERMINAL_SCROLLBACK_LINES } from '@/types/terminal';
import styles from '@/styles/modules/Settings.module.css';

const BYTES_PER_MB = 1024 * 1024;
const REPLAY_PRESETS_MB = [1, 2, 5, 10, 20];
const REPLAY_MIN_MB = 0.25;
const REPLAY_MAX_MB = 32;
const SCROLLBACK_PRESETS = [5_000, 20_000, 50_000, 100_000];
const CUSTOM = 'custom';

/** 2 → "2", 0.25 → "0.25": no trailing zeros. */
const formatMb = (mb: number): string => String(Math.round(mb * 100) / 100);

interface NumberBoxProps {
  /** The saved value, as the box writes it. */
  saved: string;
  onCommit: (value: number) => void;
  min: number;
  max: number;
  step: number;
  unit: string;
  ariaLabel: string;
}

/** A number typed freely, saved on Enter, on blur, and when the box goes away with something still typed in it. */
function NumberBox({ saved, onCommit, min, max, step, unit, ariaLabel }: NumberBoxProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const value = Number.parseFloat(draft);
    if (Number.isFinite(value)) onCommit(value);
    setDraft(null);
  };
  // Esc closes the dialog by unmounting it, and an unmounted box never blurs: save what is still typed on the way out.
  const pending = useRef({ draft, onCommit });
  useEffect(() => { pending.current = { draft, onCommit }; });
  useEffect(() => () => {
    const value = Number.parseFloat(pending.current.draft ?? '');
    if (Number.isFinite(value)) pending.current.onCommit(value);
  }, []);
  return (
    <div className={styles.bufferRow}>
      <input
        className={styles.bufferInput}
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft ?? saved}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        aria-label={ariaLabel}
      />
      <span className={styles.bufferUnit}>{unit} · {min.toLocaleString()} to {max.toLocaleString()}</span>
    </div>
  );
}

interface AmountProps {
  label: string;
  hint: string;
  /** The saved amount, in the presets' unit. */
  amount: number;
  presets: readonly number[];
  presetLabel: (preset: number) => string;
  onPick: (amount: number) => void;
  box: Omit<NumberBoxProps, 'onCommit'>;
}

function AmountChoice({ label, hint, amount, presets, presetLabel, onPick, box }: AmountProps) {
  const [customOpen, setCustomOpen] = useState(false);
  const preset = presets.find((p) => Math.abs(p - amount) < 0.001);
  const custom = customOpen || preset === undefined;
  return (
    <div className={styles.choiceField}>
      <span className={styles.choiceLabel}>{label}</span>
      <Select
        className={styles.choiceSelect}
        ariaLabel={label}
        value={custom ? CUSTOM : String(preset)}
        onChange={(v) => {
          setCustomOpen(v === CUSTOM);
          if (v !== CUSTOM) onPick(Number(v));
        }}
        options={[...presets.map((p) => ({ value: String(p), label: presetLabel(p) })), { value: CUSTOM, label: 'Custom…' }]}
      />
      {custom && <NumberBox {...box} onCommit={onPick} />}
      <p className={styles.settingsHint}>{hint}</p>
    </div>
  );
}

export default function TerminalHistorySection() {
  const bytes = useSettingsStore((s) => s.terminalReplayBufferBytes);
  const setBytes = useSettingsStore((s) => s.setTerminalReplayBufferBytes);
  const lines = useSettingsStore((s) => s.terminalScrollbackLines);
  const setLines = useSettingsStore((s) => s.setTerminalScrollbackLines);
  const mb = bytes / BYTES_PER_MB;
  return (
    <div className={styles.section}>
      <h4>Terminal history</h4>
      <AmountChoice
        label="Restored after a reload"
        hint="How much output a terminal gets back when it reconnects, AASC reloads or a session resumes."
        amount={mb}
        presets={REPLAY_PRESETS_MB}
        presetLabel={(p) => `${p} MB`}
        onPick={(v) => setBytes(v * BYTES_PER_MB)}
        box={{ saved: formatMb(mb), min: REPLAY_MIN_MB, max: REPLAY_MAX_MB, step: 0.25, unit: 'MB', ariaLabel: 'Restored after a reload, in megabytes' }}
      />
      <AmountChoice
        label="Kept while open"
        hint="How far you can scroll up in an open terminal: about 1 KB of memory a line. Both apply to newly opened terminals."
        amount={lines}
        presets={SCROLLBACK_PRESETS}
        presetLabel={(p) => `${p.toLocaleString()} lines`}
        onPick={(v) => setLines(Math.round(v))}
        box={{ saved: String(lines), min: MIN_TERMINAL_SCROLLBACK_LINES, max: MAX_TERMINAL_SCROLLBACK_LINES, step: 1000, unit: 'lines', ariaLabel: 'Kept while open, in lines' }}
      />
    </div>
  );
}
