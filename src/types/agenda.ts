/**
 * Agenda types — personal task/todo management.
 */

export type AgendaPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface AgendaSessionLink {
  sessionId: string;
  title: string;
  /** ISO timestamp. */
  linkedAt: string;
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
  /** The sessions it was linked to, oldest first (Dec 2 2026); absent = none. The title is kept because a session id
   *  outlives its card: an ended session's link still has a name. */
  sessions?: AgendaSessionLink[];
  createdAt: string;      // ISO timestamp
  updatedAt: string;      // ISO timestamp
}

export interface AgendaFilter {
  search: string;
  priority: AgendaPriority | 'all';
  tag: string | 'all';
  showCompleted: boolean;
  sortBy: 'priority' | 'dueDate' | 'createdAt';
}
