/**
 * Agenda types — personal task/todo management.
 */

export type AgendaPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface AgendaSessionLink {
  sessionId: string;
  title: string;
  /**
   * Another paired AASC computer's session (Dec 8 2026): that computer's id (remote-computers.md) and its name when
   * linked. Absent for a session on this computer. A link is identified by computer + session id.
   */
  computerId?: string;
  computer?: string;
  /** ISO timestamp. */
  linkedAt: string;
}

/**
 * The room a task is filed under (Dec 18 2026), as a snapshot: room ids belong to one Mac, so the names travel with it,
 * and the ancestors (top first) let a task whose sub-room was deleted fall back to the nearest room still there
 * (src/lib/agendaRooms.ts).
 */
export interface AgendaTaskRoom {
  id: string;
  name: string;
  ancestors?: Array<{ id: string; name: string }>;
}

export interface AgendaTask {
  id: string;
  title: string;
  description?: string;
  priority: AgendaPriority;
  tags: string[];
  dueDate?: string;      // ISO date string (YYYY-MM-DD)
  completed: boolean;
  completedAt?: string;   // ISO timestamp
  /** When it was put in Focus; absent = not focused. A completed task never has one. */
  focusedAt?: string;
  /**
   * When it became the one Superfocus task (Dec 15 2026); absent = not. At most one task has it, it is always also in
   * Focus, and completing clears it. Kept on this Mac only: the cloud agenda does not carry it.
   */
  superfocusedAt?: string;
  /** When work on it started (Dec 8 2026, the card's ▶ In progress); absent = not in progress. Completing clears it. */
  startedAt?: string;
  /**
   * When its work was handed over to be checked (Dec 29 2026, the board's Reviewing column); absent = not in review. Only
   * a started, open task has one, so an AASC that doesn't know it still shows the task as being worked on. Kept on this
   * Mac only: the cloud agenda does not carry it.
   */
  reviewAt?: string;
  /** One line about the step it is at, up to 200 characters: in Working what is needed from the person, in Reviewing what
   *  to check. Moving the task to another column clears it. Kept on this Mac only, like `reviewAt`. */
  statusNote?: string;
  /** The session that wrote `statusNote`: a remote device gets the note only when it may see that session, and never this id. */
  noteBy?: string;
  /** Its place when dragged (Dec 8 2026): lower comes first, within FOCUS or the list's Manual sort. Absent = never
   *  dragged, placed by `agendaOrderKey`. Entering or leaving FOCUS clears it: the two sections are ordered apart. */
  order?: number;
  /** The sessions it was linked to, oldest first (Dec 2 2026); absent = none. The title is kept because a session id
   *  outlives its card: an ended session's link still has a name. */
  sessions?: AgendaSessionLink[];
  /** The room it is filed under (Dec 18 2026); absent = Ungrouped. */
  room?: AgendaTaskRoom;
  /** The task it sits under (Dec 19 2026), any depth (src/lib/agendaTree.ts); absent = top level. Kept on this Mac only:
   *  the cloud agenda does not carry it. */
  parentId?: string;
  createdAt: string;      // ISO timestamp
  updatedAt: string;      // ISO timestamp
}

export interface AgendaFilter {
  search: string;
  priority: AgendaPriority | 'all';
  tag: string | 'all';
  showCompleted: boolean;
  sortBy: 'priority' | 'dueDate' | 'createdAt' | 'manual';
}
