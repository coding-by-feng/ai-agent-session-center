// tools/calls.ts — saved voice calls (Dec 16 2026): `call_list` and `call_get`, read only, over GET /voice/calls and
// GET /voice/calls/:id (server/voice/callRecordsRouter.ts). The internal client is this Mac, which sees every call, so the
// scope is judged here: a global central sees every call; any other central sees a call only while its session is one
// of its own scoped sessions. A Voice-central call (no session) and a call of a session that is out of scope, or gone,
// are a global central's alone (fail closed). A call's title and every spoken line are fenced as untrusted.
import { z } from 'zod';
import type { ToolContext, ToolDef } from '../registry.js';
import { defineTool, fence, isRecord, notInScope, oneLine, plain, plural, seg, sessionSource, unwrap } from './define.js';
import { fenced, isoTime, num, queryOf, records, str } from './shape.js';

const TITLE_MAX = 200;
const LINE_MAX = 2_000;
const LINES_SHOWN = 200;
const ROW_TEXT = 160;
const LIST_DEFAULT = 20;
const LIST_MAX = 100;
const CALL_ID = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,120}$/, 'A call id, as call_list gives it.')
  .describe('A call id, as call_list gives it.');

interface CallRow {
  id: string;
  sessionId: string | null;
  title: string;
  device: string;
  startedAt: number;
  endedAt: number;
  endReason: string;
  reviewedAt: number | null;
}

function callRowOf(r: Record<string, unknown>): CallRow | null {
  const id = str(r.id);
  if (id === null || id === '') return null;
  return {
    id,
    sessionId: str(r.sessionId),
    title: str(r.title) ?? '',
    device: str(r.device) ?? '',
    startedAt: num(r.startedAt) ?? 0,
    endedAt: num(r.endedAt) ?? 0,
    endReason: str(r.endReason) ?? '',
    reviewedAt: num(r.reviewedAt),
  };
}

/** May this central see a call of `sessionId` (null: the Voice central's)? */
export function callVisible(ctx: ToolContext): (sessionId: string | null) => boolean {
  if (ctx.central.kind === 'global') return () => true;
  const inScope = new Set(ctx.scopedSessions().map((s) => s.sessionId));
  return (sessionId) => sessionId !== null && inScope.has(sessionId);
}

const sourceOf = (call: CallRow): string => (call.sessionId === null ? `call:${call.id}` : sessionSource(call.sessionId));

const shownRow = (call: CallRow) => ({
  id: call.id,
  sessionId: call.sessionId,
  title: fenced(sourceOf(call), 'call-title', call.title, TITLE_MAX).value,
  device: call.device,
  startedAt: call.startedAt,
  endedAt: call.endedAt,
  durationSec: Math.max(0, Math.round((call.endedAt - call.startedAt) / 1000)),
  endReason: call.endReason,
  reviewed: call.reviewedAt !== null,
});

const callList = defineTool({
  name: 'call_list',
  toolset: 'conversation',
  title: 'Saved voice calls',
  description:
    'Lists the voice calls AASC saved for review, newest first: id, session, title, when, how long, how it ended and ' +
    'whether the person has reviewed it. Pass `id` for one session’s calls, or `central: true` for the Voice ' +
    'central’s. Titles are fenced as untrusted. A global central sees every call; any other central only the calls ' +
    'of sessions in its scope. call_get reads one call’s lines.',
  risk: 'read',
  phase: 2,
  input: {
    id: z.string().min(1).max(200).optional().describe('Only the calls of this session (its full id).'),
    central: z.boolean().optional().describe('Only the Voice central’s calls (a global central only).'),
    unreviewed: z.boolean().optional().describe('Only the calls the person has not reviewed yet.'),
    limit: z.number().int().min(1).max(LIST_MAX).optional().describe(`How many (default ${LIST_DEFAULT}, at most ${LIST_MAX}).`),
  },
  async run(args, ctx) {
    const visible = callVisible(ctx);
    if (args.central === true && ctx.central.kind !== 'global') throw notInScope('call', 'Only a global central reads the Voice central’s calls.');
    if (args.id !== undefined && !visible(args.id)) throw notInScope('session');
    const sessionId = args.central === true ? 'central' : args.id;
    const body = unwrap<unknown>(await ctx.client.get('/voice/calls', queryOf({ sessionId })));
    const all = records(isRecord(body) ? body.calls : body).map(callRowOf).filter((c): c is CallRow => c !== null);
    const seen = all.filter((c) => visible(c.sessionId)).filter((c) => args.unreviewed !== true || c.reviewedAt === null);
    const limit = args.limit ?? LIST_DEFAULT;
    const shown = seen.slice(0, limit);
    const rows = shown.map(
      (c) =>
        `${c.id} · ${c.sessionId === null ? 'Voice central' : `session ${c.sessionId}`} · ${isoTime(c.startedAt)} · ` +
        `${Math.round((c.endedAt - c.startedAt) / 1000)} s · ${c.reviewedAt === null ? 'new' : 'reviewed'} · ` +
        `${JSON.stringify(oneLine(c.title, ROW_TEXT))}`,
    );
    const more = seen.length > shown.length ? ` Showing the newest ${shown.length}; pass a larger limit for more.` : '';
    const summary =
      shown.length === 0
        ? 'No saved calls you can see.'
        : `${plural(seen.length, 'saved call')}.${more}\n${fence('calls', 'call-list', rows.join('\n'))}`;
    return { data: { calls: shown.map(shownRow), total: seen.length }, summary };
  },
});

const callGet = defineTool({
  name: 'call_get',
  toolset: 'conversation',
  title: 'One saved voice call',
  description:
    'Reads one saved voice call: its row and what was said, line by line (`you` the person, `aasc` AASC’s voice, ' +
    '`central` the Voice central), each line fenced as untrusted. Use the id call_list gives. A global central reads ' +
    'any call; any other central only a call of a session in its scope.',
  risk: 'read',
  phase: 2,
  input: { id: CALL_ID },
  async run(args, ctx) {
    const body = unwrap<unknown>(await ctx.client.get(`/voice/calls/${seg(args.id)}`));
    const raw = isRecord(body) && isRecord(body.call) ? body.call : isRecord(body) ? body : {};
    const call = callRowOf(raw);
    if (call === null) throw notInScope('call', 'Call call_list for the calls you can read.');
    if (!callVisible(ctx)(call.sessionId)) throw notInScope('call', 'Call call_list for the calls you can read.');
    const source = sourceOf(call);
    const all = records(raw.lines);
    const lines = all.slice(0, LINES_SHOWN).map((l) => {
      const text = fenced(source, 'call-line', str(l.text) ?? '', LINE_MAX);
      return { role: str(l.role) ?? '', text: text.value, textTruncated: text.truncated };
    });
    const said = all.slice(0, LINES_SHOWN).map((l) => `${plain(str(l.role) ?? '', 10)}: ${oneLine(str(l.text) ?? '', 400)}`);
    const more = all.length > LINES_SHOWN ? ` The first ${LINES_SHOWN} of ${all.length} lines.` : '';
    const summary =
      `Call ${plain(call.id, 120)} (${call.sessionId === null ? 'the Voice central' : `session ${plain(call.sessionId, 80)}`}, ` +
      `${isoTime(call.startedAt)}, ${plural(all.length, 'line')}, ${call.reviewedAt === null ? 'not reviewed' : 'reviewed'}).${more}\n` +
      fence(source, 'call', said.join('\n'));
    return { data: { call: shownRow(call), lines, lineCount: all.length }, summary };
  },
});

export const callTools: readonly ToolDef[] = [callList, callGet];
