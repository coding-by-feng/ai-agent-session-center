// historyOpen.ts — a central's resume of a history session, the parts its route and its tool share: what the request
// says, the folder it opens in, and the one command that goes back to the conversation (no `||`: when the conversation
// cannot be resumed nothing else starts).

import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { appendSessionName, applyClaudeLaunchFlags } from '../config.js';
import type { HistoryResumePlan } from '../historyResume.js';
import { CODEX_APPROVALS, CODEX_SANDBOXES, pinCodexCommand, type CodexMode } from './codexMode.js';
import { BYPASS_MODE, MODE_RANK } from './permissionCap.js';

export const codexPinSchema = z.object({
  sandbox: z.enum(CODEX_SANDBOXES),
  approval: z.enum(CODEX_APPROVALS),
  network: z.boolean(),
  extraRoots: z.boolean(),
  reviewer: z.enum(['user', 'auto']),
  projectCode: z.boolean().optional(),
});

export const historyAskSchema = z
  .object({
    cli: z.enum(['claude', 'codex']),
    /** What was judged and shown: the route refuses when any of these is another by now. */
    folder: z.string().min(1).max(4096),
    fileId: z.string().min(1).max(100),
    title: z.string().max(10_000),
    model: z.string().max(200).nullable(),
    effort: z.string().max(40).nullable(),
    permissionMode: z.string().nullable(),
    codex: codexPinSchema.optional(),
    pinned: z.boolean().optional(),
    remark: z.string().max(200).optional(),
    autoConfirmTrust: z.literal(false).optional(),
  })
  .strict()
  .refine((a) =>
    a.cli === 'codex'
      ? a.codex !== undefined && a.permissionMode === null
      : a.codex === undefined && a.permissionMode !== null && Object.hasOwn(MODE_RANK, a.permissionMode),
  );
export type HistoryAsk = z.infer<typeof historyAskSchema>;

type Plan = Pick<HistoryResumePlan, 'cli' | 'workingDir' | 'lastDir' | 'model' | 'effortLevel'>;

/** Where it opens: Codex in the folder it last ran in (from another it offers that one), Claude where it was launched. */
export function historyFolder(plan: Plan, projectPath: string | null | undefined): string {
  return (plan.cli === 'codex' ? plan.lastDir : undefined) || plan.workingDir || projectPath || homedir();
}

/** The launch command with its permissions named, `default` too: left out, the person's own config would choose. */
export function historyCommand(cli: 'claude' | 'codex', permissionMode: string | null, codex: CodexMode | undefined): string | null {
  if (cli === 'codex') return codex === undefined ? null : pinCodexCommand('codex', codex);
  return permissionMode === BYPASS_MODE ? 'claude --dangerously-skip-permissions' : `claude --permission-mode ${permissionMode}`;
}

/** The whole line that goes back to conversation `id`; null when it cannot be built. */
export function historyLine(id: string, command: string, plan: Plan, title: string | null): string | null {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return null;
  const base = applyClaudeLaunchFlags(command, plan.model, plan.effortLevel, { replace: true });
  return plan.cli === 'codex' ? `${base} resume '${id}'` : `${appendSessionName(base, title)} --resume '${id}'`;
}

/** What Claude itself lists as running (one file per process); null when that cannot be told. */
async function claudeLists(id: string, pids: ReadonlySet<string>, dir: string): Promise<boolean | null> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? false : null;
  }
  const alive = names.filter((n) => n.endsWith('.json') && pids.has(n.slice(0, -5)));
  const named = await Promise.all(
    alive.map(async (n): Promise<boolean | null> => {
      try {
        return (JSON.parse(await readFile(join(dir, n), 'utf8')) as { sessionId?: unknown }).sessionId === id;
      } catch {
        return null;
      }
    }),
  );
  return named.includes(true) ? true : named.includes(null) ? null : false;
}

/** Is the conversation running, by a process list (`ps -axo pid=,args=`) and Claude's own list of what it runs? */
export async function conversationRuns(id: string, ps: string, claudeDir: string): Promise<boolean | null> {
  const lines = ps.split('\n').map((l) => /^\s*(\d+)\s+(.*)$/.exec(l)).filter((m) => m !== null);
  if (lines.some(([, , args]) => args.includes(id) && /(?:^|[\s/])(?:claude|codex)(?:\s|$)/.test(args))) return true;
  return claudeLists(id, new Set(lines.map(([, pid]) => pid)), claudeDir);
}

/** Does a process of this Mac run the conversation? null when that cannot be told. */
export function processNames(id: string): Promise<boolean | null> {
  return new Promise((done) => {
    execFile('ps', ['-axo', 'pid=,args='], { timeout: 5000, maxBuffer: 32 * 1024 * 1024 }, (err, out) => {
      if (err) done(null);
      else conversationRuns(id, out, join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions')).then(done, () => done(null));
    });
  });
}
