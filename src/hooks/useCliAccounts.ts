/**
 * useCliAccounts — who Claude Code and Codex are signed in as on the host, and a switch that can be finished on this
 * screen (Accounts, Dec 24 2026). A login runs in a terminal on the host; while it is open this asks where it is every
 * LOGIN_POLL_MS, and reads the accounts again once it has finished.
 */
import { useCallback, useEffect, useState } from 'react';
import { cancelCliLogin, fetchCliAccounts, fetchCliLogin, sendCliLoginCode, startCliLogin } from '@/lib/cliAuthClient';
import { showToast } from '@/components/ui/ToastContainer';
import { CLI_AUTH_LABELS, type CliAccount, type CliAccountsReport, type CliLoginProgress } from '@/types/cliAuth';
import type { AgentCli } from '@/types/cliVersions';

export const LOGIN_POLL_MS = 1_500;

export interface OpenLogin {
  cli: AgentCli;
  terminalId: string;
  /** Null until the host has answered once. */
  progress: CliLoginProgress | null;
}

/** "Signed in", "Signed out", … under the account's address. */
export function accountState(account: CliAccount): string {
  if (account.state === 'logged-out') return 'Signed out';
  if (account.state === 'missing') return 'Not installed';
  if (account.state === 'unknown') return 'Couldn’t check the sign-in';
  return account.email || !account.method ? 'Signed in' : `Signed in with ${account.method}`;
}

export function useCliAccounts() {
  const [report, setReport] = useState<CliAccountsReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [starting, setStarting] = useState<AgentCli | null>(null);
  const [login, setLogin] = useState<OpenLogin | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (refresh: boolean): Promise<CliAccountsReport | null> => {
    const next = await fetchCliAccounts(refresh);
    setFailed(next === null);
    // An unanswered read keeps the last answer.
    if (next) setReport(next);
    return next;
  }, []);

  useEffect(() => {
    let alive = true;
    void fetchCliAccounts(true).then((next) => {
      if (!alive) return;
      setFailed(next === null);
      if (next) setReport(next);
    });
    return () => { alive = false; };
  }, []);

  const terminalId = login?.terminalId ?? null;
  useEffect(() => {
    if (!terminalId) return undefined;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      const progress = await fetchCliLogin(terminalId);
      if (!alive) return;
      if (progress?.state === 'finished') {
        setLogin(null);
        const next = await load(true);
        const account = next?.clis.find((c) => c.cli === progress.cli);
        if (account?.state === 'logged-in') showToast(`${CLI_AUTH_LABELS[progress.cli]} is signed in${account.email ? ` as ${account.email}` : ''}`, 'success');
        return;
      }
      if (progress) setLogin((l) => (l?.terminalId === terminalId ? { ...l, progress } : l));
      timer = setTimeout(() => { void look(); }, LOGIN_POLL_MS);
    };
    void look();
    return () => { alive = false; clearTimeout(timer); };
  }, [terminalId, load]);

  const start = useCallback(async (cli: AgentCli) => {
    setStarting(cli);
    setError(null);
    const result = await startCliLogin(cli);
    setStarting(null);
    if (result.ok) setLogin({ cli, terminalId: result.terminalId, progress: null });
    else setError(result.error);
  }, []);

  const enterCode = useCallback(async (code: string): Promise<boolean> => {
    if (!terminalId) return false;
    setSending(true);
    const refused = await sendCliLoginCode(terminalId, code);
    setSending(false);
    setError(refused);
    return refused === null;
  }, [terminalId]);

  const cancel = useCallback(async () => {
    if (terminalId) await cancelCliLogin(terminalId);
    setLogin(null);
    setError(null);
  }, [terminalId]);

  return { report, failed, starting, login, sending, error, start, enterCode, cancel };
}
