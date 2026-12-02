// codexMode.ts — what a Codex session may do, in AASC's permission ranks, and the flags that pin it (Dec 2026).
//
// A bare `codex` takes its sandbox and approval from ~/.codex/config.toml, a profile and the folder's own
// .codex/config.toml, and a resume takes the sandbox from them too, not from the conversation. So a central's Codex
// launch always names both, and the cap (permissionCap.ts) judges the mode that will run:
//   flags on the line  >  the effective config for the folder (`codex app-server` config/read)  >  Codex's defaults.
// Anything that cannot be determined is refused: a config that does not read, a value not in the table, a profile, and
// a project config Codex ignores only until its folder is trusted (AASC answers that dialog for a known folder).
//
// A trusted project's own rules, hooks and MCP servers run outside every sandbox (checked on 0.172, read-only and never
// included), and an agent that can write there can add them: such a folder ranks as bypass (`projectCode`).
//
// Two things the flags cannot close, checked on Codex 0.172: extra `writable_roots` of the config still apply to
// workspace-write (the brackets that would reset them do not survive a ps-printed line, so they rank as bypass), and
// an allow rule in $CODEX_HOME/rules runs a matching command outside the sandbox without asking. The rules are the
// person's standing approval; `session_get` and `session_create` say how many there are.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codexHome } from '../codexRollout.js';
import { CODEX_EFFORT_OVERRIDE, codexWords } from './relaunchRule.js';

export type CodexSandbox = 'read-only' | 'workspace-write' | 'danger-full-access';
export type CodexApproval = 'on-request' | 'never';
export const CODEX_SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'] as const;
export const CODEX_APPROVALS = ['on-request', 'never'] as const;

export interface CodexMode {
  sandbox: CodexSandbox;
  approval: CodexApproval;
  network: boolean;
  /** The sandbox may write outside the session's folder. */
  extraRoots: boolean;
  reviewer: 'user' | 'auto';
  /** The folder's own .codex runs code of its own, outside the sandbox. */
  projectCode?: boolean;
}

/** The effective config for a folder; null = the config does not say. */
export type CodexConfig = Omit<CodexMode, 'sandbox' | 'approval'> & {
  sandbox: CodexSandbox | null;
  approval: CodexApproval | null;
};

export type CodexFlags = Partial<Omit<CodexMode, 'extraRoots' | 'projectCode'>>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const asSandbox = (v: unknown): CodexSandbox | null => CODEX_SANDBOXES.find((s) => s === v) ?? null;
const asApproval = (v: unknown): CodexApproval | null => CODEX_APPROVALS.find((a) => a === v) ?? null;

/** The one table from a Codex mode to AASC's ranks (permissionCap.ts `MODE_RANK`). */
export function codexModeName(m: CodexMode): string {
  if (m.sandbox === 'danger-full-access' || m.extraRoots || m.projectCode === true) return 'bypassPermissions';
  if (m.network || m.reviewer === 'auto') return 'auto';
  if (m.sandbox === 'read-only') return m.approval === 'never' ? 'plan' : 'default';
  return m.approval === 'never' ? 'auto' : 'acceptEdits';
}

/** A Codex central's own rank, for its cap. It never rounds up as the table above does: that would loosen the cap. */
export function codexCapName(m: CodexMode): string {
  if (m.sandbox === 'danger-full-access') return 'bypassPermissions';
  if (m.sandbox === 'read-only') return m.approval === 'never' ? 'plan' : 'default';
  return m.approval === 'never' ? 'auto' : 'acceptEdits';
}

/** Is `worker` no looser than the Codex central's own mode, part by part? Ranks alone cannot tell the parts apart. */
export function codexWithin(worker: CodexMode, own: CodexMode): boolean {
  const looserApproval = worker.approval === 'never' && own.approval !== 'never' && worker.sandbox !== 'read-only';
  if (looserApproval) return false;
  if (own.sandbox === 'danger-full-access') return true;
  return (
    CODEX_SANDBOXES.indexOf(worker.sandbox) <= CODEX_SANDBOXES.indexOf(own.sandbox) &&
    (!worker.network || own.network) &&
    (!worker.extraRoots || own.extraRoots) &&
    (worker.reviewer === 'user' || own.reviewer === 'auto')
  );
}

/** What a worker runs with when the central says nothing: no looser than `cap`. */
export function codexDefaultFor(cap: string): CodexMode {
  const strict = { network: false, extraRoots: false, reviewer: 'user' } as const;
  if (cap === 'plan') return { sandbox: 'read-only', approval: 'never', ...strict };
  if (['acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'].includes(cap)) {
    return { sandbox: 'workspace-write', approval: 'on-request', ...strict };
  }
  return { sandbox: 'read-only', approval: 'on-request', ...strict };
}

const REVIEWERS: Readonly<Record<string, 'user' | 'auto'>> = { user: 'user', auto_review: 'auto', guardian_subagent: 'auto' };

function reviewerOf(v: unknown): 'user' | 'auto' | null {
  if (v === undefined || v === null) return 'user';
  return typeof v === 'string' && Object.hasOwn(REVIEWERS, v) ? REVIEWERS[v] : null;
}

/** Network and roots of a workspace-write table, or null when it is not one AASC can read. */
function workspaceOf(v: unknown): { network: boolean; extraRoots: boolean } | null {
  if (v === undefined || v === null) return { network: false, extraRoots: false };
  if (!isRecord(v)) return null;
  const network = v.network_access ?? false;
  const roots = v.writable_roots ?? [];
  if (typeof network !== 'boolean' || !Array.isArray(roots)) return null;
  return { network, extraRoots: roots.length > 0 };
}

/** What a project's config may set and still run nothing of its own. */
const PLAIN_PROJECT_KEYS: ReadonlySet<string> = new Set([
  'model', 'model_reasoning_effort', 'sandbox_mode', 'approval_policy', 'approvals_reviewer', 'sandbox_workspace_write',
]);

const runsProjectCode = (layer: unknown): boolean =>
  isRecord(layer) && isRecord(layer.name) && layer.name.type === 'project' &&
  !(isRecord(layer.config) && Object.keys(layer.config).every((k) => PLAIN_PROJECT_KEYS.has(k)));

/** The .codex folders of the project layers of a `config/read` answer. */
export function projectFoldersOf(result: unknown): string[] {
  if (!isRecord(result) || !Array.isArray(result.layers)) return [];
  return result.layers.flatMap((l) => {
    const name = isRecord(l) && isRecord(l.name) ? l.name : {};
    return name.type === 'project' && typeof name.dotCodexFolder === 'string' ? [name.dotCodexFolder] : [];
  });
}

/** The answer of `config/read` (with its layers) as a config; null when the mode cannot be determined from it. */
export function normalizeCodexConfig(result: unknown): CodexConfig | null {
  if (!isRecord(result) || !isRecord(result.config) || !Array.isArray(result.layers)) return null;
  const unreadable = result.layers.some((l) => {
    if (!isRecord(l)) return true;
    const name = isRecord(l.name) ? l.name : {};
    return (l.disabledReason ?? null) !== null || (name.profile ?? null) !== null;
  });
  const c = result.config;
  if (unreadable || (c.profile ?? null) !== null || (c.default_permissions ?? null) !== null) return null;
  const sandbox = asSandbox(c.sandbox_mode);
  const approval = asApproval(c.approval_policy);
  if ((sandbox === null && (c.sandbox_mode ?? null) !== null) || (approval === null && (c.approval_policy ?? null) !== null)) return null;
  const workspace = workspaceOf(c.sandbox_workspace_write);
  const reviewer = reviewerOf(c.approvals_reviewer);
  if (workspace === null || reviewer === null) return null;
  return { sandbox, approval, ...workspace, reviewer, projectCode: result.layers.some(runsProjectCode) };
}

/** The policy a turn really ran with (a rollout's `turn_context` payload), or null. */
export function turnModeOf(payload: unknown): CodexMode | null {
  if (!isRecord(payload) || !isRecord(payload.sandbox_policy)) return null;
  const sandbox = asSandbox(payload.sandbox_policy.type);
  const approval = asApproval(payload.approval_policy);
  const workspace = workspaceOf(payload.sandbox_policy);
  const reviewer = reviewerOf(payload.approvals_reviewer);
  if (sandbox === null || approval === null || workspace === null || reviewer === null) return null;
  return { sandbox, approval, ...workspace, reviewer };
}

/** A model AASC types: never a word that reads as a flag, or as the subcommand a later relaunch strips. */
export const isModelName = (model: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(model) && model !== 'resume' && model !== 'fork';

const NETWORK_KEY = 'sandbox_workspace_write.network_access';
const REVIEWER_KEY = 'approvals_reviewer';
const KEPT_SWITCHES: ReadonlySet<string> = new Set(['--no-daemon', '--no-alt-screen']);

interface ReadLine {
  flags: CodexFlags;
  /** The words that are no permission choice, as the shell passes them on. */
  rest: string[];
}

/** Reads a Codex line into its permission choices and everything else; null when AASC cannot be sure of it. */
function readLine(line: string): ReadLine | null {
  const words = codexWords(line);
  if (words === null) return null;
  const flags: CodexFlags = {};
  const rest: string[] = [];
  const set = <K extends keyof CodexFlags>(key: K, value: CodexFlags[K] | null): boolean => {
    if (value === null || value === undefined || flags[key] !== undefined) return false;
    flags[key] = value;
    return true;
  };
  for (let i = 1; i < words.length; i += 1) {
    const at = words[i].startsWith('--') ? words[i].indexOf('=') : -1;
    const flag = at > 0 ? words[i].slice(0, at) : words[i];
    const value = (): string => (at > 0 ? words[i].slice(at + 1) : (words[(i += 1)] ?? ''));
    if (flag === '--sandbox' || flag === '-s') {
      if (!set('sandbox', asSandbox(value()))) return null;
    } else if (flag === '--ask-for-approval' || flag === '-a') {
      if (!set('approval', asApproval(value()))) return null;
    } else if (flag === '--yolo' || flag === '--dangerously-bypass-approvals-and-sandbox') {
      if (!set('sandbox', 'danger-full-access') || !set('approval', 'never')) return null;
    } else if (flag === '-c' || flag === '--config') {
      const pair = value();
      const eq = pair.indexOf('=');
      const [key, v] = [pair.slice(0, eq), pair.slice(eq + 1)];
      if (key === NETWORK_KEY) {
        if (!set('network', v === 'true' ? true : v === 'false' ? false : null)) return null;
      } else if (key === REVIEWER_KEY) {
        if (!set('reviewer', v === 'user' ? 'user' : null)) return null;
      } else if (CODEX_EFFORT_OVERRIDE.test(pair)) rest.push('-c', pair);
      else return null;
    } else if (flag === '--model' || flag === '-m') {
      const model = value();
      if (!isModelName(model)) return null;
      rest.push(flag, model);
    } else if (KEPT_SWITCHES.has(flag)) rest.push(flag);
    else if (words[i] === 'resume' || words[i] === 'fork') {
      rest.push(words[i]);
      // One id or --last, with AASC's own switches on either side of it.
      let id = false;
      for (i += 1; i < words.length; i += 1) {
        const w = words[i];
        if (KEPT_SWITCHES.has(w)) rest.push(w);
        else if (!id && (w === '--last' || /^[A-Za-z0-9._:][A-Za-z0-9._:-]*$/.test(w))) {
          id = true;
          rest.push(w);
        } else if (w.startsWith('-') && w !== '--last') {
          i -= 1;
          break;
        } else return null;
      }
    } else return null;
  }
  return { flags, rest };
}

export const readCodexFlags = (line: string): CodexFlags | null => readLine(line)?.flags ?? null;

/** The mode a line runs with. Codex's own defaults fill what neither the line nor the config says. */
export function resolveCodexMode(flags: CodexFlags, config: CodexConfig): CodexMode {
  const sandbox = flags.sandbox ?? config.sandbox ?? 'workspace-write';
  const writes = sandbox === 'workspace-write';
  return {
    sandbox,
    approval: flags.approval ?? config.approval ?? 'on-request',
    network: writes && (flags.network ?? config.network),
    extraRoots: writes && config.extraRoots,
    reviewer: flags.reviewer ?? config.reviewer,
    ...(config.projectCode === true ? { projectCode: true } : {}),
  };
}

/** A word of a line AASC accepted, quoted where the shell would read its quotes. */
const typed = (word: string): string => (/^[A-Za-z0-9._:=-]+$/.test(word) ? word : `'${word}'`);

/** `line` with `mode` named on it in full and nothing else that chooses one; null when the line cannot be read. */
export function pinCodexCommand(line: string, mode: CodexMode): string | null {
  const read = readLine(line);
  if (read === null) return null;
  const pins = [
    `--sandbox ${mode.sandbox}`,
    `--ask-for-approval ${mode.approval}`,
    `-c ${NETWORK_KEY}=${mode.network}`,
    ...(mode.reviewer === 'user' ? [`-c ${REVIEWER_KEY}=user`] : []),
  ];
  return ['codex', ...pins, ...read.rest.map(typed)].join(' ');
}

/** How many allow rules a rules file holds. */
export function countAllowRules(text: string): number {
  const code = text.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  return [...code.matchAll(/\bdecision\s*=\s*["']allow["']/g)].length;
}

/** The allow rules of this user's Codex home; null when they cannot be read. */
export async function codexAllowRules(home: string = codexHome()): Promise<number | null> {
  try {
    const dir = join(home, 'rules');
    const files = (await readdir(dir)).filter((n) => n.endsWith('.rules'));
    const texts = await Promise.all(files.map((n) => readFile(join(dir, n), 'utf8')));
    return texts.reduce((n, t) => n + countAllowRules(t), 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : null;
  }
}
