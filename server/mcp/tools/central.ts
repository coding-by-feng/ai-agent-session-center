// tools/central.ts — the two system tools that are about centrals: what this central can reach (`scope_get`) and
// which centrals run (`central_list`). Read only; neither calls a route. scope_get also carries the playbook of the
// central's kind (instructions.ts), for a CLI that never shows a server's instructions to its model (Codex).
//
// `ctx.centrals()` is the registry's whole list, so `central_list` cuts it to what the caller may know of: a
// global central sees every central, any other sees only itself (another one's room id or project folder is
// outside its scope). Output is built field by field, never by copying a record, so a token cannot ride along
// whatever the record holds.

import { actsFreely } from '../freehand.js';
import { centralInstructions } from '../instructions.js';
import type { ToolContext, ToolDef } from '../registry.js';
import { liveWorkerCapOf } from '../openWorker.js';
import { totalWorkerCap } from '../routerConfig.js';
import { shortIdOf } from '../scope.js';
import type { EverySessionReach } from '../../../src/types/central.js';
import { MCP_MAX_PHASE, type CentralKind } from '../types.js';
import { defineTool, fence, plural, visibleRooms, refOf } from './define.js';
import { ago } from './views.js';

/** What a central's scope is called: its room's name, its project folder, or nothing for a global one. */
function scopeNameOf(kind: CentralKind, scopeRef: string | null, roomNames: ReadonlyMap<string, string>): string | null {
  if (kind === 'room') return scopeRef === null ? null : (roomNames.get(scopeRef) ?? null);
  return kind === 'project' ? scopeRef : null;
}

const roomNamesOf = (ctx: ToolContext): Map<string, string> => new Map(visibleRooms(ctx).map((r) => [r.id, r.name]));

// ---------------------------------------------------------------------------
// scope_get
// ---------------------------------------------------------------------------

/** What a plain session's setting lets its tools name (selfReach.ts). */
const SELF_REACH: Record<EverySessionReach, string> = {
  self: 'You can reach this session only.',
  project: 'You can also read, queue for (paused), prompt and hand work to the sessions in this session’s project folder.',
  all: 'You can also read, queue for (paused), prompt and hand work to every session.',
};

/** Said instead of the two lines above, or beside a central's, while "Allow without asking" is on (freehand.ts). */
const FREE_REACH =
  '“Allow without asking” is on: prompting, opening, renaming, ending and deleting run with no card. Cloud actions still ask.';

const REACH: Record<CentralKind, string> = {
  global: 'You are a global central: you can see and reach every session. Another global central and its own workers are yours to read, not to act on.',
  room: 'You are a room central: you can see and reach only the sessions of your own room.',
  project: 'You are a project central: you can see and reach only the sessions whose folder is your project folder or below it.',
  agenda: 'You are the Agenda session: you can read and change the person’s agenda, and reach no session.',
  self: 'These are this session’s own AASC tools. Prompting, handing work to or opening a session waits for the person each time; ending one is a central’s.',
};

const scopeGet = defineTool({
  name: 'scope_get',
  toolset: 'system',
  title: 'My scope',
  description:
    'Says what this central is and what it can reach: its kind (global, room or project), its name (a global one’s), its room or folder, its ' +
    'toolsets, how many sessions are in its scope now, and how many of its own sessions it has open against its cap ' +
    '(ownWorkers: live, max, the setting max comes from, and totalMax, the most all centrals together keep open). Sessions outside it answer NOT_IN_SCOPE. Its data also ' +
    'includes how to work as a central (playbook): read it when you start.',
  risk: 'read',
  phase: 1,
  input: {},
  async run(_args, ctx) {
    const { centralId, kind, name, scopeRef, cli, permissionMode, toolsets } = ctx.central;
    const inScope = ctx.scopedSessions().filter((s) => !s.isFloating);
    const live = inScope.filter((s) => s.status !== 'ended');
    const scopeName = scopeNameOf(kind, scopeRef, roomNamesOf(ctx));
    const cap = liveWorkerCapOf(ctx);
    const ownLive = ctx.workers.liveCount(centralId, ctx.sessions());
    const data = {
      centralId,
      kind,
      name,
      scopeRef,
      scopeName,
      ...(ctx.self ? { reach: ctx.self.reach } : {}),
      cli,
      permissionMode,
      toolsets: [...toolsets],
      inScopeCount: inScope.length,
      liveCount: live.length,
      ownWorkers: { live: ownLive, max: cap.max, setting: cap.setting, totalMax: totalWorkerCap() },
      playbook: centralInstructions(kind, MCP_MAX_PHASE, ctx.freehand === true),
      ...(ctx.freehand === true ? { allowWithoutAsking: true } : {}),
    };
    const named = scopeName === null ? [] : [`Your ${kind === 'room' ? 'room' : 'folder'}: ${fence('aasc', 'scope-name', scopeName)}`];
    const lines = [
      ...(actsFreely(ctx)
        ? ['These are this session’s own AASC tools. You can reach every session.']
        : [REACH[kind], ...(ctx.self ? [SELF_REACH[ctx.self.reach]] : [])]),
      ...(ctx.freehand === true ? [FREE_REACH] : []),
      ...(name === null ? [] : [`Your name: ${fence('aasc', 'central-name', name)}`]),
      ...named,
      `${plural(inScope.length, 'session')} in scope now (${live.length} live).`,
      `Your own sessions open: ${ownLive} of at most ${cap.max} (${cap.setting}).`,
      `Toolsets: ${toolsets.join(', ')}.`,
    ];
    return { data, summary: lines.join('\n') };
  },
});

// ---------------------------------------------------------------------------
// central_list
// ---------------------------------------------------------------------------

const centralList = defineTool({
  name: 'central_list',
  toolset: 'system',
  title: 'List centrals',
  description:
    'Lists the centrals that run now, oldest first: kind, name (a global one’s), room or folder, CLI, toolsets, when each started and ' +
    'the session it runs in. A global central sees them all; a room or project central sees only itself.',
  risk: 'read',
  phase: 1,
  input: {},
  async run(_args, ctx) {
    const you = ctx.central.centralId;
    const all = ctx.centrals();
    const visible = ctx.central.kind === 'global' ? all : all.filter((c) => c.centralId === you);
    const names = roomNamesOf(ctx);
    const cards = ctx.sessions();
    const centrals = visible.map((c) => {
      const card = cards.find((s) => s.central?.centralId === c.centralId);
      return {
        centralId: c.centralId,
        kind: c.kind,
        name: c.name,
        scopeRef: c.scopeRef,
        scopeName: scopeNameOf(c.kind, c.scopeRef, names),
        cli: c.cli,
        toolsets: [...c.toolsets],
        permissionMode: c.permissionMode,
        createdAt: c.createdAt,
        sessionId: card?.sessionId ?? null,
        shortId: card === undefined ? null : refOf(ctx)(card.sessionId),
        isYou: c.centralId === you,
      };
    });
    const data = { count: centrals.length, centrals };
    if (centrals.length === 0) return { data, summary: 'No central is running.' };
    const now = ctx.now();
    const rows = centrals.map((c) => {
      const scope = c.kind === 'global' ? JSON.stringify(c.name ?? 'unnamed') : JSON.stringify(c.scopeName ?? c.scopeRef ?? 'unknown');
      const card = c.shortId === null ? 'no session yet' : `session ${c.shortId}`;
      return `${c.kind} central · ${scope} · ${c.cli} · ${plural(c.toolsets.length, 'toolset')} · started ${ago(now - c.createdAt)} · ${card}${c.isYou ? ' · you' : ''}`;
    });
    const lead = `${plural(centrals.length, 'central')} ${centrals.length === 1 ? 'is' : 'are'} running (you are ${ctx.central.kind === 'global' ? 'a' : 'the'} ${ctx.central.kind} central).`;
    return { data, summary: `${lead}\n${fence('aasc', 'session-cards', rows.join('\n'))}` };
  },
});

export const centralTools: readonly ToolDef[] = [scopeGet, centralList];
