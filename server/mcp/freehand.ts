// freehand.ts — "Allow without asking" (Dec 28 2026; Settings → CENTRAL → Central sessions): with the switch on, the
// tools named here run with no Allow card, and a plain session (a `self` seat) gets the tools that end, relaunch, rename
// and file other sessions, reaching every one.
//
// What it changes is the card, never the rails. A session still never ends itself or a central; a hands-off session, one
// a person drove in the last minute and one that holds a task are still refused; the open-session limits still apply;
// and each action is still in the activity log.
//
// Both lists name tools one by one, so a tool added later keeps asking until someone puts it here. Left out on purpose:
// everything that leaves the Mac (the cloud toolset, every `outward` tool), sharing a session with other devices,
// uninstalling a skill or MCP server, and retiring a memory. `mayRunFreely` checks risk and toolset as well.
//
// The switch is read at each call (runtime.ts `allowWithoutAskingNow`), so turning it off applies at once, to the tools
// a running session was already given too (runTool.ts). Pure: nothing here reads the setting.

import type { ToolContext, ToolDef } from './registry.js';

/** The tools whose card the switch takes away. */
export const FREE_TOOLS: ReadonlySet<string> = new Set([
  // A plain session's own Allow cards (selfReach.ts SELF_ASK_TOOLS).
  'prompt_send', 'task_delegate', 'session_create',
  'session_resume', 'session_interrupt', 'session_restart', 'session_kill', 'session_close',
  'central_create', 'central_set_runtime',
  'queue_clear', 'queue_ask_enable',
  'snippet_create', 'snippet_rename', 'snippet_delete',
  'history_delete', 'note_delete', 'agenda_delete',
]);

/** What a plain session gets beside SELF_TOOLS (registry.ts) while the switch is on. Starting a central stays a central's. */
export const FREE_SELF_TOOLS: ReadonlySet<string> = new Set([
  'session_source', 'session_wait',
  'session_resume', 'session_reconnect', 'session_fork', 'session_clone',
  'session_interrupt', 'session_restart', 'session_kill', 'session_close',
  'session_set_pinned', 'session_set_muted', 'session_set_alerted', 'session_set_alert_level',
  'session_set_accent_color', 'session_set_character_model', 'session_set_ai_popup',
  'session_set_model', 'session_set_effort',
  'queue_list_all', 'queue_clear', 'queue_ask_enable', 'queue_set_item_enabled', 'queue_set_item_schedule',
  'queue_add_step', 'queue_edit_step', 'queue_remove_step', 'queue_move_step',
  'room_list', 'room_create', 'room_rename', 'room_set_color', 'room_set_alert_level', 'room_delete',
  'room_move_session', 'room_nest', 'room_reorder',
  'snippet_create', 'snippet_rename', 'snippet_delete',
  'note_delete', 'agenda_delete',
  'history_list', 'history_get', 'history_search', 'history_prompts', 'history_projects', 'history_known_projects',
  'history_delete',
]);

/** Does the switch take this tool's card away? Never for anything that leaves the Mac, whatever the list says. */
export const mayRunFreely = (tool: Pick<ToolDef, 'name' | 'risk' | 'toolset'>): boolean =>
  FREE_TOOLS.has(tool.name) && tool.risk !== 'outward' && tool.toolset !== 'cloud';

type Caller = Pick<ToolContext, 'central' | 'freehand'>;

/** Is this a plain session acting under the switch? It has a global central's reach then. */
export const actsFreely = (ctx: Caller): boolean => ctx.central.kind === 'self' && ctx.freehand === true;

/** Does this caller see everything on the Mac: a global central, or a plain session under the switch? */
export const seesAll = (ctx: Caller): boolean => ctx.central.kind === 'global' || actsFreely(ctx);
