/**
 * AccountsPage — More → Settings → Accounts (Dec 24 2026): who Claude Code and Codex are signed in as on the Mac, a
 * Switch that is finished here (open the sign-in page, paste its code), and the open sessions of another account.
 */
import { useState } from 'react';
import { Button, EmptyState, ListRow, ListSection } from '../kit';
import { accountState, useCliAccounts, type OpenLogin } from '@/hooks/useCliAccounts';
import { sessionPath } from '@/lib/chat/phoneRoutes';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { showToast } from '@/components/ui/ToastContainer';
import { useOpenScreen } from '../app/listPane';
import { useSessionStore } from '@/stores/sessionStore';
import { CLI_AUTH_LABELS, type CliAccount } from '@/types/cliAuth';
import styles from '@/styles/modules/mobile/AccountsPage.module.css';

interface LoginPanelProps {
  login: OpenLogin;
  sending: boolean;
  error: string | null;
  onCode: (code: string) => Promise<boolean>;
  onCancel: () => void;
  onRestart: () => void;
}

function DeviceCode({ code }: { code: string }) {
  const copy = () => {
    navigator.clipboard.writeText(code).then(() => showToast('Code copied', 'success'), () => showToast('Couldn’t copy the code', 'error'));
  };
  return (
    <div className={styles.codeRow}>
      <span className={styles.deviceCode} data-testid="device-code">{code}</span>
      <Button small className={styles.outline} onClick={copy}>Copy</Button>
    </div>
  );
}

function LoginPanel({ login, sending, error, onCode, onCancel, onRestart }: LoginPanelProps) {
  const [code, setCode] = useState('');
  const p = login.progress;
  const stopped = p?.state === 'stopped';
  const problem = error ?? p?.problem;
  const submit = async () => {
    if (await onCode(code)) setCode('');
  };
  return (
    <div className={styles.panel} data-testid={`login-${login.cli}`}>
      {!p?.url && !stopped && <p className={styles.note} role="status">Getting the sign-in page…</p>}
      {p?.code && <><p className={styles.note}>1. Copy this code</p><DeviceCode code={p.code} /><p className={styles.note}>2. Open the page and enter it there</p></>}
      {p?.url && !stopped && <a className={styles.link} href={p.url} target="_blank" rel="noopener noreferrer">Open the sign-in page</a>}
      {login.cli === 'claude' && p?.url && !stopped && (
        <form className={styles.codeRow} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <input
            className={styles.input}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Paste the code here"
            aria-label="Code from the sign-in page"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          {code.trim() && <Button small variant="primary" type="submit" loading={sending || !p.takesCode}>Sign in</Button>}
        </form>
      )}
      {problem && <p className={styles.problem} role="alert">{problem}</p>}
      {stopped && !problem && <p className={styles.problem} role="alert">The sign-in stopped before it finished.</p>}
      <div className={styles.panelActions}>
        {stopped && <Button small variant="primary" onClick={onRestart}>Start again</Button>}
        <Button small variant="plain" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

function OtherAccountSessions({ ids }: { ids: readonly string[] }) {
  const sessions = useSessionStore((s) => s.sessions);
  const push = useOpenScreen();
  const open = ids.flatMap((id) => sessions.get(id) ?? []);
  if (open.length === 0) return null;
  return (
    <ListSection
      header={open.length === 1 ? '1 open session uses another account' : `${open.length} open sessions use another account`}
      footer="Continuing on the new account shares that conversation with it."
    >
      {open.map((s) => {
        const title = sessionDisplayTitle(s);
        // Claude puts the choice up only once a message is sent; until then there is nothing to choose from.
        const label = s.terminalQuestion ? 'Choose' : 'Open';
        return (
          <ListRow
            key={s.sessionId}
            title={title}
            subtitle={s.terminalQuestion ? 'Asks which account to use' : 'Asks before it sends anything'}
            trailing={<Button small className={styles.outline} aria-label={`${label}: ${title}`} onClick={() => push(sessionPath(s.sessionId))}>{label}</Button>}
          />
        );
      })}
    </ListSection>
  );
}

export default function AccountsPage() {
  const { report, failed, starting, login, sending, error, start, enterCode, cancel } = useCliAccounts();
  if (!report) {
    return failed
      ? <EmptyState title="Couldn’t read the accounts" message="Your Mac didn’t answer. Check the connection, then open this page again." />
      : <EmptyState live title="Reading the accounts…" />;
  }
  const section = (account: CliAccount) => {
    const signingIn = login?.cli === account.cli;
    const label = account.state === 'logged-out' ? 'Sign in' : 'Switch';
    const footer = account.cli === 'claude'
      ? `${label} opens the sign-in page on this phone. Then paste the code here.`
      : `${label} gives you a code to enter on the sign-in page.`;
    return (
      <ListSection key={account.cli} header={CLI_AUTH_LABELS[account.cli]} footer={signingIn || account.state === 'missing' ? undefined : footer}>
        <ListRow
          title={account.email ?? accountState(account)}
          subtitle={account.email ? `${accountState(account)} on your Mac` : undefined}
          trailing={signingIn || account.state === 'missing' ? undefined : (
            <Button
              small
              className={styles.outline}
              loading={starting === account.cli}
              aria-label={`${label} ${CLI_AUTH_LABELS[account.cli]}`}
              onClick={() => void start(account.cli)}
            >
              {label}
            </Button>
          )}
        />
        {signingIn && (
          <li>
            <LoginPanel
              login={login}
              sending={sending}
              error={error}
              onCode={enterCode}
              onCancel={() => void cancel()}
              onRestart={() => { void cancel().then(() => start(account.cli)); }}
            />
          </li>
        )}
      </ListSection>
    );
  };
  const claude = report.clis.filter((c) => c.cli === 'claude');
  const rest = report.clis.filter((c) => c.cli !== 'claude');
  return (
    <>
      {error && !login && <p className={styles.problem} role="alert">{error}</p>}
      {claude.map(section)}
      <OtherAccountSessions ids={report.otherAccountSessions} />
      {rest.map(section)}
    </>
  );
}
