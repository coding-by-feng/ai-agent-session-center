/**
 * PhoneStartOptions — "Other ways to start" in the phone's New session form (Dec 24 2026): over SSH, in tmux, with a
 * command of one's own. Closed at first; opening it asks for Full control. Lazy, so the phone kit stays out of the
 * desktop's entry chunk (NewSessionModal.tsx).
 */
import { plainError } from '@/lib/requestJson';
import { useEffect, useId, useState, type ReactNode } from 'react';
import Button from '@/components/ui/Button';
import NativeSelect from '@/components/ui/NativeSelect';
import { NEW_SSH, PLAIN_START, loadSshKeys, loadTmuxSessions, type PhoneSsh, type PhoneStart, type TmuxSessionRow } from '@/lib/phoneStart';
import { requireFullControl } from '@/stores/fullControlStore';
import styles from '@/styles/modules/Modal.module.css';

export interface PhoneStartOptionsProps {
  value: PhoneStart;
  onChange: (next: PhoneStart) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Why it can't start yet; shown once the person pressed Create. */
  problem: string | null;
}

const PLAIN_TEXT = { autoCapitalize: 'none', autoCorrect: 'off', autoComplete: 'off', spellCheck: false } as const;
const SIGN_IN = [{ value: 'key', label: 'A key on the Mac' }, { value: 'password', label: 'A password' }] as const;
const PLACES = [{ value: 'mac', label: 'This Mac' }, { value: 'ssh', label: 'Another computer, over SSH' }] as const;
const TMUX = [{ value: 'none', label: 'Not in tmux' }, { value: 'new', label: 'In a new tmux session' }, { value: 'attach', label: 'Open one that is running' }] as const;
const messageOf = (err: unknown): string => plainError(err instanceof Error ? err.message : String(err));

function Labelled({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={styles.sshField}>
      <label htmlFor={id}>{label}{hint && <> <span className={styles.sshFieldHint}>({hint})</span></>}</label>
      {children(id)}
    </div>
  );
}

function SshFields({ ssh, onChange }: { ssh: PhoneSsh; onChange: (patch: Partial<PhoneSsh>) => void }) {
  const [keys, setKeys] = useState<Array<{ name: string; path: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    loadSshKeys().then((list) => { if (!gone) setKeys(list); }, (err: unknown) => { if (!gone) setError(messageOf(err)); });
    return () => { gone = true; };
  }, []);
  return (
    <>
      <Labelled label="Address">
        {(id) => <input id={id} {...PLAIN_TEXT} inputMode="url" value={ssh.host} placeholder="server.example.com" onChange={(e) => onChange({ host: e.target.value })} />}
      </Labelled>
      <Labelled label="User name">
        {(id) => <input id={id} {...PLAIN_TEXT} value={ssh.username} onChange={(e) => onChange({ username: e.target.value })} />}
      </Labelled>
      <Labelled label="Port">
        {(id) => <input id={id} {...PLAIN_TEXT} inputMode="numeric" value={ssh.port} placeholder="22" onChange={(e) => onChange({ port: e.target.value })} />}
      </Labelled>
      <Labelled label="Sign in with">
        {(id) => (
          <NativeSelect id={id} className={styles.phoneSelect} value={ssh.signIn} onChange={(signIn) => onChange({ signIn })} options={SIGN_IN} />
        )}
      </Labelled>
      {ssh.signIn === 'key' ? (
        <Labelled label="Key">
          {(id) => (
            <>
              <NativeSelect id={id} className={styles.phoneSelect} value={ssh.keyPath} onChange={(keyPath) => onChange({ keyPath })} options={[{ value: '', label: 'SSH chooses' }, ...keys.map((k) => ({ value: k.path, label: k.name }))]} />
              {error && <span className={styles.sshFieldError} role="alert">{error}</span>}
            </>
          )}
        </Labelled>
      ) : (
        <Labelled label="Password">
          {(id) => <input id={id} type="password" autoComplete="off" value={ssh.password} onChange={(e) => onChange({ password: e.target.value })} />}
        </Labelled>
      )}
      <Labelled label="Folder on that computer">
        {(id) => <input id={id} {...PLAIN_TEXT} value={ssh.folder} placeholder="~" onChange={(e) => onChange({ folder: e.target.value })} />}
      </Labelled>
    </>
  );
}

function TmuxPicker({ ssh, value, onChange }: { ssh: PhoneSsh | null; value: string; onChange: (name: string) => void }) {
  const [found, setFound] = useState<TmuxSessionRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const find = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (await requireFullControl('Find tmux sessions')) setFound(await loadTmuxSessions(ssh));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Labelled label="tmux session">
      {(id) => (
        <>
          <div className={styles.workdirInputRow}>
            <input id={id} {...PLAIN_TEXT} value={value} placeholder="Its name" onChange={(e) => onChange(e.target.value.trim())} />
            <Button onClick={() => void find()} aria-busy={busy}>{busy ? 'Looking…' : 'Find'}</Button>
          </div>
          {error && <span className={styles.sshFieldError} role="alert">{error}</span>}
          {found?.length === 0 && <span className={styles.sshFieldHint} role="status">No tmux sessions found.</span>}
          {found && found.length > 0 && (
            <div className={styles.phoneStack} role="group" aria-label="tmux sessions">
              {found.map((s) => <Button key={s.name} pressed={value === s.name} onClick={() => onChange(s.name)}><span className={styles.phoneStackText}>{s.name}</span></Button>)}
            </div>
          )}
        </>
      )}
    </Labelled>
  );
}

export default function PhoneStartOptions({ value, onChange, open, onOpenChange, problem }: PhoneStartOptionsProps) {
  const toggle = () => {
    if (open) { onChange(PLAIN_START); onOpenChange(false); return; }
    void requireFullControl('Other ways to start').then((ok) => { if (ok) onOpenChange(true); });
  };
  return (
    <>
      <Button onClick={toggle} aria-expanded={open}>{open ? 'Start the usual way' : 'SSH, tmux or your own command…'}</Button>
      {open && (
        <>
          <Labelled label="Your own command" hint="instead of the CLI above">
            {(id) => <input id={id} {...PLAIN_TEXT} value={value.ownCommand} placeholder="npm run dev" onChange={(e) => onChange({ ...value, ownCommand: e.target.value })} />}
          </Labelled>
          <Labelled label="Runs on">
            {(id) => (
              <NativeSelect id={id} className={styles.phoneSelect} value={value.ssh ? 'ssh' : 'mac'} options={PLACES} onChange={(place) => onChange({ ...value, ssh: place === 'ssh' ? NEW_SSH : null, tmuxName: '' })} />
            )}
          </Labelled>
          {value.ssh && <SshFields ssh={value.ssh} onChange={(patch) => onChange({ ...value, ssh: { ...NEW_SSH, ...value.ssh, ...patch } })} />}
          <Labelled label="tmux">
            {(id) => (
              <NativeSelect id={id} className={styles.phoneSelect} value={value.tmux} options={TMUX} onChange={(tmux) => onChange({ ...value, tmux, tmuxName: '' })} />
            )}
          </Labelled>
          {value.tmux === 'attach' && <TmuxPicker ssh={value.ssh} value={value.tmuxName} onChange={(tmuxName) => onChange({ ...value, tmuxName })} />}
          {problem && <span className={styles.sshFieldError} role="alert">{problem}</span>}
        </>
      )}
    </>
  );
}
