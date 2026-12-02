// codexReport.ts — a Codex card's real permissions for session_get: its latest turn's, else what it was started with and
// the config of its folder. Also how many allow rules run commands outside any of it.
import type { Session } from '../../src/types/session.js';
import { codexAllowRules, codexModeName, readCodexFlags, resolveCodexMode, type CodexMode } from './codexMode.js';
import type { OpenWorkerDeps } from './openWorker.js';
import { storedCommandsOf } from './relaunchRule.js';

export interface CodexReport {
  sandbox: string;
  approval: string;
  network: boolean;
  extraRoots: boolean;
  reviewer: string;
  rank: string;
  from: 'turn' | 'launch' | 'unknown';
  /** Allow rules of the person's Codex home: a command one matches runs outside the sandbox without asking. */
  allowRules: number | null;
}

async function launchMode(s: Session, deps: Pick<OpenWorkerDeps, 'codexConfig'>): Promise<CodexMode | null> {
  const [command] = storedCommandsOf(s);
  const flags = command === undefined ? null : readCodexFlags(command);
  if (flags === null) return null;
  const config = await deps.codexConfig(s.sshConfig?.workingDir || s.projectPath);
  return config === null ? null : resolveCodexMode(flags, config);
}

export async function codexReportOf(
  s: Session,
  deps: Pick<OpenWorkerDeps, 'codexConfig' | 'codexTurn'>,
  allowRules: () => Promise<number | null> = codexAllowRules,
): Promise<CodexReport> {
  const turn = (await deps.codexTurn(s.sessionId)) ?? (s.launchResumeId ? await deps.codexTurn(s.launchResumeId) : null);
  const mode = turn ?? (await launchMode(s, deps));
  const rules = await allowRules();
  if (mode === null) {
    return { sandbox: 'unknown', approval: 'unknown', network: false, extraRoots: false, reviewer: 'unknown', rank: 'unknown', from: 'unknown', allowRules: rules };
  }
  return { ...mode, rank: codexModeName(mode), from: turn === null ? 'launch' : 'turn', allowRules: rules };
}
