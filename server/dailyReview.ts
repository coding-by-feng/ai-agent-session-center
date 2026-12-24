// dailyReview.ts — the PROMPTS Days view's server side (Nov 20 2026): one local day's typed prompts,
// grouped project › room › session, and the day's summary, written when asked and kept in SQLite.
//
//   GET  /api/daily-review?day=YYYY-MM-DD        → the grouped day + its kept summary (stale or not)
//   POST /api/daily-review/:day/summary          → writes the summary, answers it when done
//   GET  /api/shared-daily-review?day=YYYY-MM-DD → the same day over shared sessions only
//   POST /api/shared-daily-review/:day/summary   → a summary of those alone (kept in memory, Dec 24 2026)
//                                                  (Dec 19 2026, plan D14: phones and other remote devices)
//
// Host only: apiRouter mounts `requireLocalForHistory` in front, because a day crosses every session
// and a remote device may see only the sessions shared with it.
//
// The model call is injected (`runModel`): apiRouter passes the same tool-less, MCP-less `claude -p`
// the recap uses, and tests pass a fake, so no test starts a process. One summary is written at a
// time; the input is built here from the day's rows (capped by `dailySummaryInput`), so a caller
// cannot choose what goes to the model.

import { createHash } from 'crypto';
import { Router, type Request, type Response } from 'express';
import {
  DAILY_SUMMARY_INSTRUCTION,
  buildDailyReview,
  cleanDailySummary,
  clipDailyText,
  dailySummaryInput,
  dayBounds,
  type DailyPromptRow,
} from '../src/lib/dailyReview.js';
import type { DailyReview, DailySummary } from '../src/types/dailyReview.js';
import log from './logger.js';

/** The model `SUMMARIZE_CLAUDE_ARGS` runs: recorded with each summary. */
export const DAILY_SUMMARY_MODEL = 'haiku';

/** One row of `daily_reviews`. */
export interface StoredDailySummary {
  day: string;
  summary: string;
  model: string;
  promptCount: number;
  sessionCount: number;
  /** Which prompts it was written from (`fingerprint`), to tell when a newer one was typed. */
  fingerprint: string;
  generatedAt: number;
}

export interface DailyReviewDeps {
  /** Typed prompts with `from <= timestamp < to`, any order. */
  readPrompts: (from: number, to: number) => DailyPromptRow[];
  /** A lookup of the room each session is in now, made once per request. */
  roomOf: () => (sessionId: string) => string | null;
  /** The shared day's rooms: only rooms a remote device may see. Falls back to `roomOf`. */
  sharedRoomOf?: () => (sessionId: string) => string | null;
  getSummary: (day: string) => StoredDailySummary | null;
  saveSummary: (row: StoredDailySummary) => void;
  /** Ask the small model; resolves with its plain-text answer. */
  runModel: (prompt: string) => Promise<string>;
  /** May a remote device see this session (plan D14)? Absent: the shared route lists nothing. */
  isShared?: (sessionId: string) => boolean;
  now?: () => number;
}

export type DailyReadResult = { ok: true; review: DailyReview } | { ok: false; status: 400; error: string };
export type DailySummarizeResult =
  | { ok: true; summary: DailySummary }
  | { ok: false; status: 400 | 404 | 429 | 502; error: string };

const MAX_SHARED_SUMMARIES = 60;
/** Model runs all remote devices together may start in an hour: each spends the owner's plan. */
const SHARED_RUNS_PER_HOUR = 10;
const HOUR_MS = 3_600_000;
const BAD_DAY = 'Pick a day as YYYY-MM-DD.';

/** Words for the person: never a raw error, which can carry paths. */
function reasonOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'ENOENT') return 'the Claude CLI isn’t installed on this Mac';
  if ((err as { killed?: unknown } | null)?.killed === true || code === 'ETIMEDOUT') return 'the summarizer took too long';
  return 'the summarizer failed';
}

/** The prompts a summary covers, as one short hash: a new prompt that day changes it. */
function fingerprint(review: Omit<DailyReview, 'summary' | 'summarizing'>): string {
  const ids = review.projects.flatMap((p) => p.rooms.flatMap((r) => r.sessions.flatMap((s) => s.prompts.map((q) => q.id))));
  return createHash('sha256').update(ids.sort((a, b) => a - b).join(',')).digest('hex').slice(0, 32);
}

function toSummary(row: StoredDailySummary, current: string): DailySummary {
  return { text: row.summary, model: row.model, promptCount: row.promptCount, generatedAt: row.generatedAt, stale: row.fingerprint !== current };
}

export function createDailyReviewService(deps: DailyReviewDeps): {
  read: (day: string) => DailyReadResult;
  readShared: (day: string) => DailyReadResult;
  summarize: (day: string) => Promise<DailySummarizeResult>;
  router: Router;
} {
  const now = deps.now ?? Date.now;
  let running: string | null = null;

  const grouped = (day: string) => {
    const bounds = dayBounds(day);
    if (!bounds) return null;
    return buildDailyReview(day, deps.readPrompts(bounds.from, bounds.to), deps.roomOf());
  };

  const read = (day: string): DailyReadResult => {
    const review = grouped(day);
    if (!review) return { ok: false, status: 400, error: BAD_DAY };
    const kept = deps.getSummary(day);
    return {
      ok: true,
      // Clipped for the browser only: the fingerprint and the model's input use the whole day.
      // `summarizing` names this day alone; a press on another day meanwhile still gets the 429.
      review: { ...clipDailyText(review), summary: kept ? toSummary(kept, fingerprint(review)) : null, summarizing: running === day },
    };
  };

  /** The summaries written for remote devices, from shared sessions alone. Never in the Mac's own table; gone at a restart. */
  const sharedSummaries = new Map<string, StoredDailySummary>();
  const groupedShared = (day: string) => {
    const bounds = dayBounds(day);
    if (!bounds) return null;
    const isShared = deps.isShared ?? (() => false);
    const seen = new Map<string, boolean>();
    const rows = deps.readPrompts(bounds.from, bounds.to).filter((row) => {
      let ok = seen.get(row.session_id);
      if (ok === undefined) {
        ok = isShared(row.session_id);
        seen.set(row.session_id, ok);
      }
      return ok;
    });
    return buildDailyReview(day, rows, (deps.sharedRoomOf ?? deps.roomOf)());
  };

  // The Mac's kept summary covers every session that day, so it can name ones a remote device may not see: never shown
  // here. One written for remote devices is shown only while the shared prompts are those it was written from: a session
  // unshared since must not stay readable in it.
  const readShared = (day: string): DailyReadResult => {
    const review = groupedShared(day);
    if (!review) return { ok: false, status: 400, error: BAD_DAY };
    const kept = sharedSummaries.get(day);
    const summary = kept && kept.fingerprint === fingerprint(review) ? toSummary(kept, kept.fingerprint) : null;
    return { ok: true, review: { ...clipDailyText(review), summary, summarizing: running === `shared ${day}` } };
  };
  const keepShared = (row: StoredDailySummary): void => {
    sharedSummaries.delete(row.day);
    sharedSummaries.set(row.day, row);
    if (sharedSummaries.size > MAX_SHARED_SUMMARIES) sharedSummaries.delete(sharedSummaries.keys().next().value!);
  };

  const summarize = (day: string): Promise<DailySummarizeResult> => write(day, day, grouped(day), deps.saveSummary);
  let sharedRuns: readonly number[] = [];
  const summarizeShared = async (day: string): Promise<DailySummarizeResult> => {
    const review = groupedShared(day);
    if (review && review.promptCount > 0 && running === null) {
      const at = now();
      sharedRuns = sharedRuns.filter((t) => at - t < HOUR_MS);
      if (sharedRuns.length >= SHARED_RUNS_PER_HOUR) return { ok: false, status: 429, error: 'Too many summaries this hour. Try again later.' };
      sharedRuns = [...sharedRuns, at];
    }
    return write(day, `shared ${day}`, review, keepShared);
  };

  /** One model run at a time, for the Mac and remote devices together. */
  const write = async (
    day: string, name: string, review: ReturnType<typeof grouped>, save: (row: StoredDailySummary) => void,
  ): Promise<DailySummarizeResult> => {
    if (!review) return { ok: false, status: 400, error: BAD_DAY };
    if (review.promptCount === 0) return { ok: false, status: 404, error: 'Nothing was typed on this day.' };
    if (running !== null) return { ok: false, status: 429, error: 'A summary is already being written. Try again when it is done.' };
    running = name;
    try {
      const answer = cleanDailySummary(await deps.runModel(`${DAILY_SUMMARY_INSTRUCTION}\n\n---\n${dailySummaryInput(review)}`));
      if (!answer) return { ok: false, status: 502, error: 'Could not summarize: the summarizer returned nothing.' };
      const row: StoredDailySummary = {
        day,
        summary: answer,
        model: DAILY_SUMMARY_MODEL,
        promptCount: review.promptCount,
        sessionCount: review.sessionCount,
        fingerprint: fingerprint(review),
        generatedAt: now(),
      };
      save(row);
      return { ok: true, summary: toSummary(row, row.fingerprint) };
    } catch (err: unknown) {
      log.warn('daily-review', `Summary of ${day} failed: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, status: 502, error: `Could not summarize: ${reasonOf(err)}.` };
    } finally {
      running = null;
    }
  };

  const router = Router();
  router.get('/daily-review', (req: Request, res: Response) => {
    const day = typeof req.query.day === 'string' ? req.query.day : '';
    const out = read(day);
    if (!out.ok) {
      res.status(out.status).json({ success: false, error: out.error });
      return;
    }
    res.json(out.review);
  });
  router.get('/shared-daily-review', (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const day = typeof req.query.day === 'string' ? req.query.day : '';
    const out = readShared(day);
    if (!out.ok) {
      res.status(out.status).json({ success: false, error: out.error });
      return;
    }
    res.json(out.review);
  });
  // Two routes, each with its own function: Express matches a path in any letter case, so telling them apart by
  // `req.path` once let `/Shared-daily-review` run the whole day past the host-only guard.
  const answerWith = (run: (day: string) => Promise<DailySummarizeResult>) => async (req: Request, res: Response): Promise<void> => {
    const out = await run(String(req.params.day ?? ''));
    if (!out.ok) {
      res.status(out.status).json({ success: false, error: out.error });
      return;
    }
    res.json({ ok: true, summary: out.summary });
  };
  router.post('/daily-review/:day/summary', answerWith(summarize));
  router.post('/shared-daily-review/:day/summary', answerWith(summarizeShared));

  return { read, readShared, summarize, router };
}
