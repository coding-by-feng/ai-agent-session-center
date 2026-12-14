// agendaSessionLinks.ts — where an agenda task's link to a session goes (Dec 2 2026).

/** The History tab's deep link to one session's detail (routes/HistoryView.tsx reads `session`). */
export function historySessionUrl(sessionId: string): string {
  return `/history?session=${encodeURIComponent(sessionId)}`;
}
