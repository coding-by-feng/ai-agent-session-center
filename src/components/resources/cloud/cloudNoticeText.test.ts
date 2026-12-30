// cloudNoticeText.test.ts — one message per cloud state, shared by Sync and Projects.
import { describe, expect, it } from 'vitest';
import type { CloudStatus } from '@/types/cloud';
import { cloudNotice } from './cloudNoticeText';

const at = (state: CloudStatus['state'], over: Partial<Parameters<typeof cloudNotice>[0]> = {}) =>
  cloudNotice({ status: { connection: null, state, lastError: null }, loaded: true, changed: false, error: null, ...over });

describe('cloudNotice', () => {
  it('says nothing while the cloud works, or before the first answer', () => {
    expect(at('connected')).toBeNull();
    expect(at('disconnected', { loaded: false })).toBeNull();
  });

  it.each([
    ['offline', 'retry', 'Try again'],
    ['revoked', 'connect', 'Reconnect'],
    ['disconnected', 'connect', 'Connect'],
  ] as const)('%s offers %s', (state, action, label) => {
    expect(at(state)).toMatchObject({ action, label });
  });

  it('a status that couldn’t be read asks to try again and gives the reason, whatever the last state was', () => {
    expect(at('disconnected', { error: 'No answer' })).toMatchObject({ action: 'retry', hint: 'No answer' });
  });

  it('a changed account asks for a check, but a signed-out computer comes first', () => {
    expect(at('connected', { changed: true })).toMatchObject({ action: 'retry', label: 'Check again' });
    expect(at('revoked', { changed: true })).toMatchObject({ action: 'connect', label: 'Reconnect' });
  });
});
