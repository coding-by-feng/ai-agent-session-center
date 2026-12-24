// cliUpdateRestart.ts — restart a Claude session by itself after Claude Code updates (Dec 2 2026, by request).
//
// Claude Code installs an update in the background and prints "✔ Update installed · /restart to apply";
// the running CLI stays on the old binary until it is restarted. Before this, only a desktop restart
// (every session relaunched at once) or a /restart typed into each session brought the new version in.
// Now `updateBannerDetector.ts` marks a session when its terminal prints the line, and the sweep here
// restarts it through the toolbar Restart path (`restartSessionTerminal`: a fresh PTY, the same card,
// `claude --resume <id>`) once it is safe — see `updateRestartRefusal`. Once per banner: the new terminal
// starts unmarked.
//
//   GET /api/cli-update-restart-setting → { ok, enabled }
//   PUT /api/cli-update-restart-setting { enabled }
//
// This Mac only. On by default; saved beside server-config.json (`cli-update-restart.json`, atomic write).

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import log from './logger.js';
import { isLocalRequest } from './requestLocality.js';
import { asksInTerminal } from '../src/lib/terminalQuestion.js';
import type { Session } from '../src/types/session.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const UPDATE_SWEEP_EVERY_MS = 15_000;
/** No output and no hook for this long before a restart: a turn that just ended may still be printing. */
export const UPDATE_QUIET_MS = 30_000;
/** At most this many restarts per sweep, one after the other, so an update does not relaunch every CLI at once. */
export const UPDATE_RESTARTS_PER_SWEEP = 2;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

// ---- the setting ----

function settingFile(): string {
  if (process.env.AASC_CLI_UPDATE_RESTART_FILE) return process.env.AASC_CLI_UPDATE_RESTART_FILE;
  return process.env.APP_USER_DATA
    ? join(process.env.APP_USER_DATA, 'cli-update-restart.json')
    : join(__dirname, '..', 'data', 'cli-update-restart.json');
}

let cachedEnabled: boolean | null = null;

/** On unless switched off (the default is on). */
export function getUpdateRestartEnabled(): boolean {
  if (cachedEnabled === null) {
    try {
      const value = (JSON.parse(readFileSync(settingFile(), 'utf8')) as { enabled?: unknown }).enabled;
      cachedEnabled = value !== false;
    } catch {
      cachedEnabled = true;
    }
  }
  return cachedEnabled;
}

export function setUpdateRestartEnabled(enabled: boolean): void {
  const file = settingFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ enabled })}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  cachedEnabled = enabled;
}

// ---- which sessions printed the banner ----

/** sessionId → the terminal that printed the banner. A different terminal now means it was already restarted. */
const pending = new Map<string, string>();

export function markUpdatePending(sessionId: string, terminalId: string): void {
  pending.set(sessionId, terminalId);
}

export function pendingUpdateRestarts(): ReadonlyMap<string, string> {
  return pending;
}

/** @internal — test only. */
export function __resetUpdateRestartForTest(): void {
  pending.clear();
  cachedEnabled = null;
}

// ---- the rules ----

export interface UpdateRestartContext {
  now: number;
  /** The terminal that printed the banner. */
  bannerTerminalId: string;
  /** Is this terminal open, and not a window onto tmux (a fresh PTY would not stop the agent inside tmux)? */
  terminalRestartable: (terminalId: string) => boolean;
  /** When the terminal last printed (typing echoes, so a person at the prompt counts). */
  lastOutputAt: (terminalId: string) => number | undefined;
  /** Text typed into the terminal and not sent yet, or a queue write waiting for its Enter. */
  hasUnsentInput: (terminalId: string) => boolean;
  /** A restart of this card is already running. */
  isRestarting: (sessionId: string) => boolean;
}

export type UpdateRestartSession = Pick<
  Session,
  'sessionId' | 'status' | 'terminalId' | 'backgroundTaskCount' | 'pendingRequest' | 'terminalQuestion' | 'lastActivityAt'
  | 'asleepAt' | 'startupCommand' | 'sshCommand' | 'sshConfig' | 'isFloating' | 'isFork' | 'launchResumeId'
>;

/** The CLI word a launch line starts with (after any `VAR=value` prefixes). */
function commandWord(line: string | undefined): string {
  for (const word of (line ?? '').trim().split(/\s+/)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    return word.split('/').pop() ?? '';
  }
  return '';
}

/**
 * Why `s` is not restarted now. 'drop' kinds end the wait for good (the banner's terminal is gone, or the
 * session can never be restarted this way); the rest are retried on the next sweep.
 */
export function updateRestartRefusal(s: UpdateRestartSession, ctx: UpdateRestartContext): { reason: string; drop: boolean } | null {
  if (s.status === 'ended' || s.asleepAt) return { reason: 'ended', drop: true };
  if (s.terminalId !== ctx.bannerTerminalId) return { reason: 'restarted', drop: true };
  if (!ctx.terminalRestartable(s.terminalId)) return { reason: 'no-terminal', drop: true };
  if (s.isFloating || s.isFork) return { reason: 'floating', drop: true };
  if (commandWord(s.startupCommand || s.sshCommand || s.sshConfig?.command || 'claude') !== 'claude') return { reason: 'not-claude', drop: true };
  const host = s.sshConfig?.host;
  if (host && !LOCAL_HOSTS.has(host)) return { reason: 'remote', drop: true };
  const resumeId = /^(?:term|pty)-/.test(s.sessionId) && s.launchResumeId ? s.launchResumeId : s.sessionId;
  if (!UUID_RE.test(resumeId)) return { reason: 'not-resumable', drop: true };
  if (ctx.isRestarting(s.sessionId)) return { reason: 'restarting', drop: false };
  if (s.status !== 'idle' && s.status !== 'waiting') return { reason: 'busy', drop: false };
  if (s.pendingRequest || asksInTerminal(s)) return { reason: 'asking', drop: false };
  if ((s.backgroundTaskCount ?? 0) > 0) return { reason: 'background-shells', drop: false };
  if (ctx.hasUnsentInput(s.terminalId)) return { reason: 'typing', drop: false };
  const quietSince = Math.max(s.lastActivityAt ?? 0, ctx.lastOutputAt(s.terminalId) ?? 0);
  if (ctx.now - quietSince < UPDATE_QUIET_MS) return { reason: 'recent', drop: false };
  return null;
}

// ---- the sweep ----

export interface UpdateRestartDeps {
  getSession: (sessionId: string) => UpdateRestartSession | undefined;
  enabled?: () => boolean;
  terminalRestartable: UpdateRestartContext['terminalRestartable'];
  lastOutputAt: UpdateRestartContext['lastOutputAt'];
  hasUnsentInput: UpdateRestartContext['hasUnsentInput'];
  isRestarting: UpdateRestartContext['isRestarting'];
  /** Restart the card through the toolbar Restart path; resolves true when it went through. */
  restart: (sessionId: string) => Promise<boolean>;
  now?: () => number;
}

/** One pass over the marked sessions. Answers the ids restarted. */
export async function sweepUpdateRestarts(deps: UpdateRestartDeps): Promise<string[]> {
  if (pending.size === 0) return [];
  if (!(deps.enabled ?? getUpdateRestartEnabled)()) return [];
  const restarted: string[] = [];
  for (const [sessionId, bannerTerminalId] of [...pending]) {
    if (restarted.length >= UPDATE_RESTARTS_PER_SWEEP) break;
    const s = deps.getSession(sessionId);
    if (!s) { pending.delete(sessionId); continue; }
    const refusal = updateRestartRefusal(s, {
      now: (deps.now ?? Date.now)(),
      bannerTerminalId,
      terminalRestartable: deps.terminalRestartable,
      lastOutputAt: deps.lastOutputAt,
      hasUnsentInput: deps.hasUnsentInput,
      isRestarting: deps.isRestarting,
    });
    if (refusal) {
      if (refusal.drop) {
        pending.delete(sessionId);
        log.debug('update-restart', `Session ${sessionId.slice(0, 8)} not restarted for the CLI update: ${refusal.reason}`);
      }
      continue;
    }
    // Taken off first: a failed restart is not retried in a loop (the banner's terminal may be half gone).
    pending.delete(sessionId);
    try {
      if (await deps.restart(sessionId)) {
        log.info('update-restart', `Session ${sessionId.slice(0, 8)} restarted to apply a Claude Code update`);
        restarted.push(sessionId);
      } else {
        log.warn('update-restart', `Session ${sessionId.slice(0, 8)}: restart for the CLI update was refused`);
      }
    } catch (err) {
      log.warn('update-restart', `Session ${sessionId.slice(0, 8)}: restart failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return restarted;
}

/** Sweep every UPDATE_SWEEP_EVERY_MS; one sweep at a time. Answers the stop function. */
export function startCliUpdateRestart(deps: UpdateRestartDeps): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running || pending.size === 0) return;
    running = true;
    sweepUpdateRestarts(deps)
      .catch((err) => log.warn('update-restart', `Sweep failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => { running = false; });
  }, UPDATE_SWEEP_EVERY_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

// ---- the routes ----

const bodySchema = z.object({ enabled: z.boolean() });

export function createCliUpdateRestartRouter(isLocal: (req: Request) => boolean = (req) => isLocalRequest(req)): Router {
  const router = Router();
  router.get('/cli-update-restart-setting', (req: Request, res: Response) => {
    if (!isLocal(req)) { res.status(404).json({ ok: false, error: 'Not found' }); return; }
    res.json({ ok: true, enabled: getUpdateRestartEnabled() });
  });
  router.put('/cli-update-restart-setting', (req: Request, res: Response) => {
    if (!isLocal(req)) { res.status(404).json({ ok: false, error: 'Not found' }); return; }
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ ok: false, error: 'enabled must be true or false' }); return; }
    try {
      setUpdateRestartEnabled(parsed.data.enabled);
    } catch (err) {
      log.error('update-restart', `Saving the setting failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ ok: false, error: 'Could not save the setting' });
      return;
    }
    log.info('update-restart', `Restart sessions after a Claude Code update: ${parsed.data.enabled ? 'on' : 'off'}`);
    res.json({ ok: true, enabled: parsed.data.enabled });
  });
  return router;
}
