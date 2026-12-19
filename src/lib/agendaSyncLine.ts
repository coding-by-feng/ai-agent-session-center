// agendaSyncLine.ts — the Cloud account dialog's one-line agenda sync status (Dec 8 2026, CloudAgendaSync).
import type { AgendaSyncStatus } from '@/types/agendaSync';

/** The status line re-reads this often while the dialog is open: rounds run on their own. */
export const AGENDA_STATUS_POLL_MS = 15_000;

export function agendaSyncLine(status: AgendaSyncStatus, now: number): string {
  switch (status.state) {
    case 'off':
      // Only from a server older than Dec 19 2026, which still had a switch.
      return 'Off. The agenda stays on this Mac.';
    case 'pending':
      return status.pending > 0 ? `${status.pending} ${status.pending === 1 ? 'change' : 'changes'} waiting` : 'Starting…';
    case 'synced': {
      if (status.lastSyncAt === null) return 'On';
      const min = Math.floor((now - status.lastSyncAt) / 60_000);
      if (min < 1) return 'Synced just now';
      if (min < 60) return `Synced ${min} min ago`;
      const h = Math.floor(min / 60);
      return h < 24 ? `Synced ${h} h ago` : `Synced ${Math.floor(h / 24)} d ago`;
    }
    default:
      return status.message ?? 'Not syncing';
  }
}
