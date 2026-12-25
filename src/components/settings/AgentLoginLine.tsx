/**
 * AgentLoginLine — a CLI's sign-in under way, under its row in Settings ▸ ADVANCED ▸ Agents (Dec 24 2026). On this Mac
 * the page opens in the browser by itself; from another computer it is opened, and its code pasted, here.
 */
import { useState } from 'react';
import type { OpenLogin } from '@/hooks/useCliAccounts';
import styles from '@/styles/modules/Settings.module.css';

export default function AgentLoginLine({ login, sending, onCode, onCancel }: {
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
