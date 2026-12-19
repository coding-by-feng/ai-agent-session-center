// tools/agendaLinks.ts — link an agenda task to a session, or unlink it (Dec 18 2026). Filed under `agenda` by
// agenda.ts's export line. One link at a time through PUT /api/agenda/:id (`linkSession` / `unlinkSession`), so two
// callers linking at once both keep theirs.
//
// Who may link what: a plain session only itself (the `/aasc-agenda` skill links the session it runs in); a central
// any session in its scope (`resolveTarget`); a room central only its room's tasks (agendaReach.ts).

import { z } from 'zod';
import type { ToolContext, ToolDef } from '../registry.js';
import { ToolError } from '../types.js';
import { defineTool, plain, resolveTarget, seg, unwrap } from './define.js';
import { assertTaskInReach, noSuchTask, ownSessionId, taskInReachOrThrow } from './agendaReach.js';
import { records, str } from './shape.js';
import { sessionDisplayTitle } from '../../../src/lib/sessionDisplayTitle.js';

const LINK_TITLE_MAX = 120;
const TASK_ID = z.string().min(1).max(100).describe('The task’s id, as agenda_list shows it.');
const SESSION = z.string().trim().min(1).max(200).optional();

/** The session a call names: a plain session only itself; a central any session in scope. */
function targetOf(ctx: ToolContext, ref: string | undefined): { sessionId: string; title: string } {
  if (ctx.central.kind === 'self') {
    const own = ownSessionId(ctx);
    if (own === null) throw new ToolError('UNAVAILABLE', 'AASC does not hold this session’s card yet.', 'Try again in a moment.');
    if (ref !== undefined && ref !== own && ctx.resolveSessionId(ref) !== own) {
      throw new ToolError('NOT_IN_SCOPE', 'A session links only itself to a task.', 'Leave session out to link this session.');
    }
    const card = ctx.scopedSessions()[0];
    return { sessionId: own, title: (card ? sessionDisplayTitle(card) : '') || 'Session' };
  }
  if (ref === undefined) throw new ToolError('INVALID', 'Name the session to link.', 'Pass a session id from session_list.');
  const s = resolveTarget(ctx, ref);
  return { sessionId: s.sessionId, title: sessionDisplayTitle(s) || 'Session' };
}

const agendaLinkSession = defineTool({
  name: 'agenda_link_session',
  toolset: 'agenda',
  title: 'Link a session to an agenda task',
  description:
    'Links a session to a task of the person’s agenda, so the task shows which sessions work on it and how they are ' +
    'doing: id as agenda_list shows it, and session (a session id from session_list; a plain session leaves it out ' +
    'and links only itself). Linking again keeps one link. The person reads the agenda: link only what they asked for.',
  risk: 'write',
  phase: 3,
  input: { id: TASK_ID, session: SESSION.describe('The session to link; a plain session leaves it out (itself).') },
  async run(args, ctx) {
    await assertTaskInReach(ctx, args.id);
    const target = targetOf(ctx, args.session);
    const title = target.title.slice(0, LINK_TITLE_MAX);
    const answer = await ctx.client.put(`/agenda/${seg(args.id)}`, { linkSession: { sessionId: target.sessionId, title } });
    if (answer.status === 404) throw noSuchTask();
    unwrap<unknown>(answer);
    return {
      data: { id: args.id, sessionId: target.sessionId, linked: true },
      summary: `Session ${plain(target.sessionId, 12)} linked to agenda task ${plain(args.id, 80)}.`,
      activity: [{ summary: `linked a session to agenda task ${plain(args.id, 80)}`, detail: { taskId: args.id, sessionId: target.sessionId } }],
    };
  },
});

const agendaUnlinkSession = defineTool({
  name: 'agenda_unlink_session',
  toolset: 'agenda',
  title: 'Unlink a session from an agenda task',
  description:
    'Removes one session’s link from a task: id as agenda_list shows it, and session (a plain session leaves it out ' +
    'and unlinks only itself). A central may also unlink a session that has ended, by the id agenda_list shows.',
  risk: 'write',
  phase: 3,
  input: { id: TASK_ID, session: SESSION.describe('The linked session; a plain session leaves it out (itself).') },
  async run(args, ctx) {
    const task = await taskInReachOrThrow(ctx, args.id);
    const linked = records(task.sessions).filter((l) => str(l.computerId) === null).map((l) => str(l.sessionId) ?? '');
    let sessionId: string;
    if (ctx.central.kind !== 'self' && args.session !== undefined && linked.includes(args.session)
      && !ctx.sessions().some((s) => s.sessionId === args.session)) {
      sessionId = args.session; // ended: no card to scope-check, and the link is this task's own
    } else {
      sessionId = targetOf(ctx, args.session).sessionId;
    }
    if (!linked.includes(sessionId)) {
      throw new ToolError('NOT_FOUND', 'That session is not linked to the task.', 'agenda_list shows each task’s linked sessions.');
    }
    const answer = await ctx.client.put(`/agenda/${seg(args.id)}`, { unlinkSession: sessionId });
    if (answer.status === 404) throw noSuchTask();
    unwrap<unknown>(answer);
    return {
      data: { id: args.id, sessionId, linked: false },
      summary: `Session ${plain(sessionId, 12)} unlinked from agenda task ${plain(args.id, 80)}.`,
      activity: [{ summary: `unlinked a session from agenda task ${plain(args.id, 80)}`, detail: { taskId: args.id, sessionId } }],
    };
  },
});

export const agendaLinkTools: readonly ToolDef[] = [agendaLinkSession, agendaUnlinkSession];
