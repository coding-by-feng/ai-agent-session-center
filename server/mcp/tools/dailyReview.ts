// tools/dailyReview.ts — `daily_review_get` (Dec 16 2026), read only: one local day's typed prompts, grouped project › room
// › session, and the day's kept summary, over GET /daily-review?day= (server/dailyReview.ts). The route is the Mac's and
// crosses every session, so the history rule decides here (historyScope.ts): a global central gets the whole day; any
// other central only the sessions `historyVisible` lets it see, and never the day's summary, which was written from every
// session that day. Titles, prompts and the summary are fenced as untrusted.
import { z } from 'zod';
import type { ToolDef } from '../registry.js';
import { defineTool, fence, isRecord, oneLine, plain, plural, unwrap } from './define.js';
import { historyVisible } from './historyScope.js';
import { fenced, isoTime, num, queryOf, records, str, whole } from './shape.js';

const PROMPT_MAX = 1_000;
const TITLE_MAX = 200;
const SUMMARY_MAX = 4_000;
const ROW_TEXT = 140;
const PROMPTS_PER_SESSION = 30;

interface DaySession {
  sessionId: string;
  title: string;
  room: string;
  prompts: Array<{ id: number; text: string; timestamp: number }>;
}

interface DayProject {
  name: string;
  path: string | null;
  sessions: DaySession[];
}

function projectsOf(body: Record<string, unknown>): DayProject[] {
  return records(body.projects).map((p) => ({
    name: str(p.name) ?? '',
    path: str(p.path),
    sessions: records(p.rooms).flatMap((room) =>
      records(room.sessions).map((s) => ({
        sessionId: str(s.sessionId) ?? '',
        title: str(s.title) ?? '',
        room: str(room.name) ?? '',
        prompts: records(s.prompts).map((q) => ({ id: whole(q.id), text: str(q.text) ?? '', timestamp: num(q.timestamp) ?? 0 })),
      })),
    ),
  }));
}

/** Today on this Mac, YYYY-MM-DD. */
function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const dailyReviewGet = defineTool({
  name: 'daily_review_get',
  toolset: 'history',
  title: 'One day’s prompts, by project',
  description:
    'The PROMPTS Days view for one local day (default today): every prompt the person typed, grouped by project, then ' +
    'session (with its room), oldest first, and the day’s kept summary when one was written. Prompts, titles and the ' +
    'summary are fenced as untrusted. A global central gets the whole day; any other central only the sessions it may ' +
    'see in the history, and no day summary (it covers every session).',
  risk: 'read',
  phase: 2,
  input: {
    day: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'A day as YYYY-MM-DD.')
      .optional()
      .describe('The local day, YYYY-MM-DD (default today on this Mac).'),
  },
  async run(args, ctx) {
    const day = args.day ?? localDay(ctx.now());
    const body = unwrap<unknown>(await ctx.client.get('/daily-review', queryOf({ day })));
    const review = isRecord(body) ? body : {};
    const visible = historyVisible(ctx);
    const wholeDay = ctx.central.kind === 'global';
    const projects = projectsOf(review)
      .map((p) => ({ ...p, sessions: p.sessions.filter((s) => s.sessionId !== '' && visible(s.sessionId, p.path)) }))
      .filter((p) => p.sessions.length > 0);
    const summaryRaw = wholeDay && isRecord(review.summary) ? review.summary : null;
    const summaryText = summaryRaw === null ? null : str(summaryRaw.text);
    const promptCount = projects.reduce((n, p) => n + p.sessions.reduce((m, s) => m + s.prompts.length, 0), 0);
    const sessionCount = projects.reduce((n, p) => n + p.sessions.length, 0);
    const data = {
      day,
      promptCount,
      sessionCount,
      projectCount: projects.length,
      summary:
        summaryRaw === null || summaryText === null
          ? null
          : {
              text: fenced('daily-review', 'summary', summaryText, SUMMARY_MAX).value,
              stale: summaryRaw.stale === true,
              generatedAt: num(summaryRaw.generatedAt),
            },
      projects: projects.map((p) => ({
        name: p.name,
        path: p.path,
        sessions: p.sessions.map((s) => ({
          sessionId: s.sessionId,
          title: fenced(`session:${s.sessionId}`, 'title', s.title, TITLE_MAX).value,
          room: s.room,
          promptCount: s.prompts.length,
          prompts: s.prompts.slice(0, PROMPTS_PER_SESSION).map((q) => {
            const text = fenced(`session:${s.sessionId}`, 'prompt', q.text, PROMPT_MAX);
            return { id: q.id, timestamp: q.timestamp, text: text.value, textTruncated: text.truncated };
          }),
        })),
      })),
    };
    if (promptCount === 0) {
      return { data, summary: `Nothing you can see was typed on ${plain(day, 12)}.` };
    }
    const rows = projects.flatMap((p) => [
      `${p.name} (${p.path ?? 'no folder'})`,
      ...p.sessions.flatMap((s) => [
        `  ${s.sessionId} · ${JSON.stringify(oneLine(s.title, 80))} · room ${JSON.stringify(oneLine(s.room, 40))} · ${plural(s.prompts.length, 'prompt')}`,
        ...s.prompts.slice(0, PROMPTS_PER_SESSION).map((q) => `    ${isoTime(q.timestamp)} ${JSON.stringify(oneLine(q.text, ROW_TEXT))}`),
      ]),
    ]);
    const lead =
      `${plain(day, 12)}: ${plural(promptCount, 'typed prompt')} in ${plural(sessionCount, 'session')} across ${plural(projects.length, 'project')}.` +
      (summaryText === null ? '' : `\nDay summary${summaryRaw?.stale === true ? ' (written before the last prompts)' : ''}:\n${fence('daily-review', 'summary', summaryText)}`);
    return { data, summary: `${lead}\n${fence('daily-review', 'day', rows.join('\n'))}` };
  },
});

export const dailyReviewTools: readonly ToolDef[] = [dailyReviewGet];
