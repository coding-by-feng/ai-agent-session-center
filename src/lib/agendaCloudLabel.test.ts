import { describe, expect, it } from 'vitest';
import { agendaCloudLabel } from './agendaCloudLabel';
import type { AgendaSyncState, AgendaSyncStatus } from '@/types/agendaSync';

const status = (state: AgendaSyncState): AgendaSyncStatus => ({
  state, account: null, lastSyncAt: null, pending: 0, unsendable: 0, message: null, accountChanged: false,
});

describe('agendaCloudLabel', () => {
  it('says the tasks are saved to the cloud only when sync is on', () => {
    expect(agendaCloudLabel(status('synced')).text).toBe('Saved to cloud');
    expect(agendaCloudLabel(status('pending')).text).toBe('Saving to cloud…');
    expect(agendaCloudLabel(status('off')).text).toBe('Not in cloud');
  });

  it('names the states that need the owner', () => {
    expect(agendaCloudLabel(status('needs-sign-in')).text).toBe('Sign in again');
    expect(agendaCloudLabel(status('paused')).text).toBe('Cloud paused');
    expect(agendaCloudLabel(status('offline')).text).toBe('Cloud offline');
    expect(agendaCloudLabel(status('unsupported')).text).toBe('No cloud agenda');
  });

  it('reads as checking before the first answer', () => {
    expect(agendaCloudLabel(null)).toEqual({ text: 'Cloud', spoken: 'Agenda cloud sync: checking' });
  });
});
