/**
 * AgentsSection — Settings ▸ ADVANCED ▸ Agents (Dec 26 2026; Agent accounts and Agent CLIs before): one row for each
 * CLI this computer's terminals start, with who it is signed in as, its version, Switch and Update. Update runs the
 * CLI's own updater there; progress arrives on the WebSocket (`cli_update`), so every open window follows along. The
 * phone's twins are mobile/screens/AccountsPage and AgentClisSection.
 */
import { showToast } from '@/components/ui/ToastContainer';
import { accountState, useCliAccounts } from '@/hooks/useCliAccounts';
import { useCliVersionsLive } from '@/hooks/useCliVersionsLive';
import { CLI_NAMES, describeCli, type CliTone } from '@/lib/cliVersionsView';
import { useCliVersionsStore } from '@/stores/cliVersionsStore';
import type { CliAccount } from '@/types/cliAuth';
import type { AgentCli } from '@/types/cliVersions';
import AgentLoginLine from './AgentLoginLine';
import CliUpdateLog from './CliUpdateLog';
import CliUpdateRestartSetting from './CliUpdateRestartSetting';
import OtherAccountSessions from './OtherAccountSessions';
import styles from '@/styles/modules/Settings.module.css';

const TONE_CLASS: Record<CliTone, string> = {
  neutral: styles.cliDotNeutral,
  available: styles.cliDotAvailable,
  busy: styles.cliDotBusy,
  ok: styles.cliDotOk,
  error: styles.cliDotError,
};

const CLIS = Object.keys(CLI_NAMES) as AgentCli[];

const checkedLabel = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const accountLine = (a: CliAccount): string => (a.email ? `${accountState(a)} as ${a.email}` : accountState(a));

export default function AgentsSection() {
  const accounts = useCliAccounts();
  const { report, login, starting } = accounts;
  const items = useCliVersionsStore((s) => s.items);
  const loading = useCliVersionsStore((s) => s.loading);
  const versionsError = useCliVersionsStore((s) => s.error);
  const load = useCliVersionsStore((s) => s.load);
  const update = useCliVersionsStore((s) => s.update);
  const busy = useCliVersionsLive();

  const onUpdate = async (cli: AgentCli) => {
    const refused = await update(cli);
    if (refused) showToast(refused, 'error');
  };

  const row = (cli: AgentCli) => {
    const account = report?.clis.find((c) => c.cli === cli);
    const info = items?.find((i) => i.cli === cli);
    if (!account && !info) return null;
    const view = info && describeCli(info, busy);
    const name = CLI_NAMES[cli];
    const signInLabel = account?.state === 'logged-out' ? 'Sign in' : 'Switch';
    const signingIn = login?.cli === cli;
    // A CLI that isn't installed says so once: the version line does.
    const saysAccount = account && !(account.state === 'missing' && view);
    return (
      <li key={cli} className={styles.cliRow}>
        <span className={`${styles.cliDot} ${TONE_CLASS[view?.tone ?? 'neutral']}`} aria-hidden="true" />
        <span className={`${styles.cliText} ${styles.agentText}`}>
          <span className={styles.cliName}>{name}</span>
          {saysAccount && <span className={styles.cliStatus}>{accountLine(account)}</span>}
          {view && <span className={styles.cliStatus} aria-live="polite">{view.status}</span>}
        </span>
        <span className={styles.agentActions}>
          {account && account.state !== 'missing' && !signingIn && (
            <button type="button" className={styles.fontBtn} disabled={starting !== null} aria-label={`${signInLabel} ${name}`} onClick={() => void accounts.start(cli)}>
              {starting === cli ? 'Opening…' : signInLabel}
            </button>
          )}
          {view && (
            <button type="button" className={styles.fontBtn} disabled={!!view.disabledReason} title={view.disabledReason} aria-label={`Update ${name}`} onClick={() => void onUpdate(cli)}>
              {view.buttonLabel}
            </button>
          )}
        </span>
        {signingIn && <AgentLoginLine login={login} sending={accounts.sending} onCode={accounts.enterCode} onCancel={() => void accounts.cancel()} />}
        {/* One per run: a log hidden last time still opens by itself on the next failure. */}
        {info && <CliUpdateLog key={info.update.startedAt ?? 'none'} info={info} name={name} />}
      </li>
    );
  };

  const checkedAt = items?.[0]?.checkedAt;
  return (
    <div className={styles.section} id="agent-accounts">
      <h4>Agents</h4>
      {accounts.error && <p className={styles.cliError} role="alert">{accounts.error}</p>}
      {accounts.failed && <p className={styles.cliError} role="alert">Couldn’t read the accounts.</p>}
      {versionsError && <p className={styles.cliError} role="alert">{versionsError}</p>}
      {!report && !items && !accounts.failed && !versionsError && <p className={styles.settingsHint}>Reading accounts and versions…</p>}
      {(report || items) && <ul className={styles.cliList}>{CLIS.map(row)}</ul>}
      {report && <OtherAccountSessions ids={report.otherAccountSessions} />}
      <div className={`${styles.cliFooter} ${styles.agentFooter}`}>
        <button
          type="button"
          className={styles.fontBtn}
          disabled={loading || busy !== null}
          title={busy ? 'Wait for the update to finish.' : undefined}
          onClick={() => void load(true)}
        >
          {loading ? 'Checking…' : 'Check again'}
        </button>
        {checkedAt !== undefined && <span className={styles.settingsHint}>Versions checked at {checkedLabel(checkedAt)}</span>}
      </div>
      <CliUpdateRestartSetting inSection />
    </div>
  );
}
