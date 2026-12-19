// agendaCloudLabel.ts — what AGENDA's ☁ button says about Agenda Cloud Sync (Dec 11 2026).
import type { AgendaSyncStatus } from '@/types/agendaSync';

/** How often AGENDA re-reads the sync state while it is open: rounds run on their own. */
export const AGENDA_CLOUD_POLL_MS = 15_000;

/** The button's short text and its spoken name. `null` status = not read yet or unreadable. */
export function agendaCloudLabel(status: AgendaSyncStatus | null): { text: string; spoken: string } {
  if (!status) return { text: 'Cloud', spoken: 'Agenda cloud sync: checking' };
  switch (status.state) {
    case 'off':
      return { text: 'Not in cloud', spoken: 'Agenda cloud sync is off: tasks stay on this Mac. Open the cloud account' };
    case 'synced':
      return { text: 'Saved to cloud', spoken: 'Agenda tasks are saved to the cloud account' };
    case 'pending':
      return { text: 'Saving to cloud…', spoken: 'Agenda tasks are being saved to the cloud account' };
    case 'offline':
      return { text: 'Cloud offline', spoken: 'Agenda cloud sync can’t reach the cloud; it retries' };
    case 'paused':
      return { text: 'Cloud paused', spoken: 'Agenda cloud sync is paused: this Mac is signed out' };
    case 'needs-sign-in':
      return { text: 'Sign in again', spoken: 'Agenda cloud sync needs this Mac to sign in again' };
    default:
      return { text: 'No cloud agenda', spoken: 'The cloud account has no agenda service' };
  }
}

/**
 * Whether the empty AGENDA offers to turn sync on (Dec 19 2026): signing in alone never syncs the
 * agenda, so a second computer signed in to the same account showed a bare "No tasks yet". Only on
 * this Mac (status is null elsewhere), signed in, sync off, and nothing here yet. It only opens the
 * dialog: the Merge / Use the account's tasks question still decides.
 */
export function offerAgendaSync(status: AgendaSyncStatus | null, taskCount: number): boolean {
  return status?.state === 'off' && status.signedIn === true && taskCount === 0;
}
