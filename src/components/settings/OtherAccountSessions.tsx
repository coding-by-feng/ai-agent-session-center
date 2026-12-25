/** The open sessions that belong to another account than the one signed in now, each with an Open (Dec 24 2026). */
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import styles from '@/styles/modules/Settings.module.css';

export default function OtherAccountSessions({ ids }: { ids: readonly string[] }) {
  const sessions = useSessionStore((s) => s.sessions);
  const open = ids.flatMap((id) => sessions.get(id) ?? []);
  if (open.length === 0) return null;
  const show = (id: string) => {
    useSessionStore.getState().selectSession(id);
    useUiStore.getState().closeModal();
  };
  return (
    <>
      <p className={styles.settingsHint}>
        {open.length === 1 ? '1 open session uses another account.' : `${open.length} open sessions use another account.`} Each
        asks before it sends anything. Continuing on the new account shares that conversation with it.
      </p>
      <ul className={styles.cliList}>
        {open.map((s) => (
          <li key={s.sessionId} className={styles.cliRow}>
            <span className={styles.cliText}><span className={styles.cliName}>{sessionDisplayTitle(s)}</span></span>
            <button type="button" className={styles.fontBtn} aria-label={`Open ${sessionDisplayTitle(s)}`} onClick={() => show(s.sessionId)}>Open</button>
          </li>
        ))}
      </ul>
    </>
  );
}
