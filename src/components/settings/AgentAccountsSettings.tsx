/**
 * Settings ▸ ADVANCED ▸ Agent accounts (Dec 24 2026): who Claude Code and Codex are signed in as, a Switch, and the open
 * sessions that belong to another account. The phone's twin is mobile/screens/AccountsPage. On this Mac the sign-in page
 * opens in the browser by itself; from another computer it is opened, and its code pasted, here.
 */
import { useState } from 'react';
import { accountState, useCliAccounts, type OpenLogin } from '@/hooks/useCliAccounts';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { CLI_AUTH_LABELS, type CliAccount } from '@/types/cliAuth';
import styles from '@/styles/modules/Settings.module.css';

function LoginLine({ login, sending, onCode, onCancel }: {
  login: OpenLogin; sending: boolean; onCode: (code: string) => Promise<boolean>; onCancel: () => void;
}) {
  const [code, setCode] = useState('');
  const p = login.progress;
  const stopped = p?.state === 'stopped';
  const waiting = p?.url && !stopped;
  return (
    <div className={styles.accountLogin} data-testid={`login-${login.cli}`}>
      <span className={styles.cliStatus} role="status">
        {stopped ? 'The sign-in stopped before it finished.' : waiting ? 'Finish signing in on the page in your browser.' : 'Getting the sign-in page…'}
      </span>
      {p?.code && !stopped && <span className={styles.cliStatus}>Enter this code there: <strong className={styles.accountCode}>{p.code}</strong></span>}
      {p?.problem && <span className={styles.cliError} role="alert">{p.problem}</span>}
      {login.cli === 'claude' && waiting && (
        <form className={styles.accountForm} onSubmit={(e) => { e.preventDefault(); void onCode(code).then((ok) => { if (ok) setCode(''); }); }}>
          <input
            className={styles.accountInput}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="If the page shows a code, paste it here"
            aria-label="Code from the sign-in page"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className={styles.fontBtn} disabled={!code.trim() || sending || !p.takesCode}>Sign in</button>
        </form>
      )}
      <div className={styles.accountForm}>
        {waiting && <a className={styles.fontBtn} href={p.url!} target="_blank" rel="noopener noreferrer">Open the sign-in page</a>}
        <button type="button" className={styles.fontBtn} onClick={onCancel}>{stopped ? 'Close' : 'Cancel'}</button>
      </div>
    </div>
  );
}

function OtherAccountSessions({ ids }: { ids: readonly string[] }) {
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

export default function AgentAccountsSettings() {
  const { report, failed, starting, login, sending, error, start, enterCode, cancel } = useCliAccounts();
  const row = (account: CliAccount) => {
    const signingIn = login?.cli === account.cli;
    const label = account.state === 'logged-out' ? 'Sign in' : 'Switch';
    return (
      <li key={account.cli} className={styles.cliRow}>
        <span className={styles.cliText}>
          <span className={styles.cliName}>{CLI_AUTH_LABELS[account.cli]}</span>
          <span className={styles.cliStatus}>{account.email ? `${accountState(account)} as ${account.email}` : accountState(account)}</span>
        </span>
        {!signingIn && account.state !== 'missing' && (
          <button type="button" className={styles.fontBtn} disabled={starting !== null} aria-label={`${label} ${CLI_AUTH_LABELS[account.cli]}`} onClick={() => void start(account.cli)}>
            {starting === account.cli ? 'Opening…' : label}
          </button>
        )}
        {signingIn && <LoginLine login={login} sending={sending} onCode={enterCode} onCancel={() => void cancel()} />}
      </li>
    );
  };
  return (
    <div className={styles.section} id="agent-accounts">
      <h4>Agent accounts</h4>
      {error && <p className={styles.cliError} role="alert">{error}</p>}
      {!report && <p className={styles.settingsHint}>{failed ? 'Couldn’t read the accounts.' : 'Reading the accounts…'}</p>}
      {report && <ul className={styles.cliList}>{report.clis.map(row)}</ul>}
      {report && <OtherAccountSessions ids={report.otherAccountSessions} />}
    </div>
  );
}
