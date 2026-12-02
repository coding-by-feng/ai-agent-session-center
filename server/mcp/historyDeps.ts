// historyDeps.ts — what judging a history session reads on the live server. Tool tests replace this module, so nothing
// they run reaches the database, the conversations or the process list. db.ts opens the database as it loads, so it is
// loaded only by a read: the modules that list the tools must not open one.

import { planHistoryResume, type HistoryResumePlan } from '../historyResume.js';
import { sessionLaunchOf, type SessionLaunch } from '../sessionLaunch.js';
import { processNames } from './historyOpen.js';

export interface HistoryRow {
  id: string;
  title: string | null;
  project_path: string | null;
}

export interface HistoryDeps {
  row(id: string): Promise<HistoryRow | null>;
  plan(id: string, projectPath: string): Promise<HistoryResumePlan | null>;
  /** How it ran; null for a session from before AASC kept that. Throws when it cannot be read. */
  launch(id: string): SessionLaunch | null;
  /** Was it ever a central's own session? Its calls are in the activity log. Throws when that cannot be read. */
  wasCentral(id: string): Promise<boolean>;
  /** Does a process name the conversation? null when that cannot be told. */
  running(id: string): Promise<boolean | null>;
}

const live: HistoryDeps = {
  row: async (id) => (await import('../db.js')).getSessionRow(id) as HistoryRow | null,
  plan: (id, projectPath) => planHistoryResume(id, projectPath),
  launch: (id) => sessionLaunchOf(id),
  wasCentral: async (id) => {
    const db = (await import('../db.js')).dbHandle();
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mcp_activity'").get();
    return table !== undefined && db.prepare('SELECT 1 FROM mcp_activity WHERE central_session_id = ? LIMIT 1').get(id) !== undefined;
  },
  running: (id) => processNames(id),
};

export const historyDeps = (): HistoryDeps => live;
