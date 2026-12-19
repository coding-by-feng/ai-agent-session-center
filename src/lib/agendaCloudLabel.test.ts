import { describe, expect, it } from 'vitest';
import { agendaCloudLabel, offerAgendaSync } from './agendaCloudLabel';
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

describe('offerAgendaSync (Dec 19 2026)', () => {
  const off = (signedIn?: boolean): AgendaSyncStatus => ({ ...status('off'), signedIn });
  it('offers the switch on a signed-in Mac with sync off and no tasks', () => {
    expect(offerAgendaSync(off(true), 0)).toBe(true);
  });
  it('stays quiet when signed out, unknown, on, unread or holding tasks', () => {
    expect(offerAgendaSync(off(false), 0)).toBe(false);
    expect(offerAgendaSync(off(undefined), 0)).toBe(false);
    expect(offerAgendaSync({ ...status('synced'), signedIn: true }, 0)).toBe(false);
    expect(offerAgendaSync(null, 0)).toBe(false);
    expect(offerAgendaSync(off(true), 3)).toBe(false);
  });
});
