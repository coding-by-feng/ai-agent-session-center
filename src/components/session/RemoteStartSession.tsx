/**
 * RemoteStartSession — "New session" on another computer's frame (Dec 20 2026, plan Part E): only where that
 * computer's team grant, or its Full control (Dec 31 2026), lets people here start sessions (`start.folders`), and only
 * in those folders ('any' asks for a path). That computer checks the folder again, runs a plain Claude or Codex there, and the new session opens here.
 */
import { useState } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import IconButton from '@/components/ui/IconButton';
import Field from '@/components/ui/Field';
import NativeSelect from '@/components/ui/NativeSelect';
import TextInput from '@/components/ui/TextInput';
import { useUiStore } from '@/stores/uiStore';
import { refreshComputer } from '@/stores/computerControlStore';
import { ComputerActError, startComputerSession, type ComputerStart } from '@/lib/computersApi';
import { showRemoteSession } from './showRemoteSession';
import styles from '@/styles/modules/RemoteComputerFrames.module.css';

type Agent = 'claude' | 'codex';
const AGENTS = [{ value: 'claude' as const, label: 'Claude' }, { value: 'codex' as const, label: 'Codex' }];

export default function RemoteStartSession({ computerId, computerName, start }: {
  computerId: string; computerName: string; start: ComputerStart;
}) {
  const modalId = `remote-start-${computerId}`;
  const openModal = useUiStore((s) => s.openModal);
  const closeModal = useUiStore((s) => s.closeModal);
  const folders = start.folders === 'any' ? null : start.folders;
  const [folder, setFolder] = useState(folders?.[0] ?? '');
  const [agent, setAgent] = useState<Agent>('claude');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = folders && !folders.includes(folder) ? folders[0] ?? '' : folder;

  const submit = async () => {
    if (busy || !chosen.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const sessionId = await startComputerSession(computerId, chosen.trim(), agent);
      closeModal();
      void refreshComputer(computerId);
      showRemoteSession(computerId, computerName, sessionId);
    } catch (err) {
      setError(err instanceof ComputerActError ? err.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <IconButton
        size="sm"
        label="New session"
        ariaLabel={`New session on ${computerName}`}
        description={folders ? 'Start a session there, in a folder its team grant allows' : 'Start a session there, in any folder'}
        onClick={() => { setError(null); openModal(modalId); }}
      >
        <span aria-hidden="true">+</span>
      </IconButton>
      <Modal modalId={modalId} title={`New session on ${computerName}`}>
        <form className={styles.startForm} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Field label="Folder">
            {folders ? (
              <NativeSelect value={chosen} onChange={setFolder} options={folders.map((f) => ({ value: f, label: f }))} />
            ) : (
              <TextInput value={folder} onChange={(e) => setFolder(e.currentTarget.value)} placeholder="~/Documents/project" spellCheck={false} />
            )}
          </Field>
          <Field label="Agent">
            <NativeSelect value={agent} onChange={setAgent} options={AGENTS} />
          </Field>
          {error && <p className={styles.startError} role="alert">{error}</p>}
          <span className={styles.confirmRow}>
            <Button size="sm" variant="quiet" type="button" onClick={() => closeModal()}>Cancel</Button>
            <Button size="sm" variant="primary" type="submit" disabled={busy || !chosen.trim()}>{busy ? 'Starting…' : 'Start'}</Button>
          </span>
        </form>
      </Modal>
    </>
  );
}
