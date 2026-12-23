import { describe, expect, it } from 'vitest';
import { createWarnGate, pushStatusFromError, pushStatusFromResult, readPushStatus } from '../server/push/pushStatus.js';
import { CloudError } from '../server/cloud/types.js';

const AT = 1_798_000_000_000;

describe('pushStatusFromResult', () => {
  it('is on when a phone got it', () => {
    expect(pushStatusFromResult({ sent: 1, failed: 0, disabled: 0 }, 'finished', AT)).toEqual({ state: 'on', at: AT, kind: 'finished' });
  });
  it('counts a partial delivery as on', () => {
    expect(pushStatusFromResult({ sent: 1, failed: 1, disabled: 1 }, 'approval', AT).state).toBe('on');
  });
  it('says no phone signed up when there was nobody to send to', () => {
    expect(pushStatusFromResult({ sent: 0, failed: 0, disabled: 0 }, 'input', AT).state).toBe('no_phones');
  });
  it('says the phones turned it off when every one is disabled', () => {
    expect(pushStatusFromResult({ sent: 0, failed: 0, disabled: 2 }, 'input', AT).state).toBe('phones_off');
  });
  it('is an error when every delivery failed', () => {
    expect(pushStatusFromResult({ sent: 0, failed: 2, disabled: 1 }, 'input', AT).state).toBe('error');
  });
  it('treats a sink that reports nothing (a test or older sink) as on', () => {
    expect(pushStatusFromResult(undefined, 'finished', AT).state).toBe('on');
  });
});

describe('pushStatusFromError', () => {
  it('names a backend without push keys', () => {
    const err = new CloudError('push_unconfigured', 'Push notifications are not configured on the backend.');
    expect(pushStatusFromError(err, 'finished', AT)).toEqual({ state: 'unconfigured', at: AT, kind: 'finished' });
  });
  it('reads a lost connection as not connected', () => {
    expect(pushStatusFromError(new CloudError('disconnected', 'x'), 'input', AT).state).toBe('not_connected');
    expect(pushStatusFromError(new CloudError('offline', 'x'), 'input', AT).state).toBe('not_connected');
  });
  it('leaves the status alone for a collapsed or rate-limited push (not a fault)', () => {
    expect(pushStatusFromError(new CloudError('push_collapsed', 'x', 429), 'finished', AT)).toBeNull();
    expect(pushStatusFromError(new CloudError('rate_limited', 'x', 429), 'finished', AT)).toBeNull();
  });
  it('is a plain error otherwise', () => {
    expect(pushStatusFromError(new Error('boom'), 'input', AT).state).toBe('error');
    expect(pushStatusFromError(new CloudError('backend_error', 'x'), 'input', AT).state).toBe('error');
  });
});

describe('readPushStatus (client side)', () => {
  it('keeps a well-formed status', () => {
    expect(readPushStatus({ state: 'on', at: AT, kind: 'finished' })).toEqual({ state: 'on', at: AT, kind: 'finished' });
  });
  it('drops anything else to null', () => {
    expect(readPushStatus(undefined)).toBeNull();
    expect(readPushStatus({ state: 'party', at: AT })).toBeNull();
    expect(readPushStatus({ state: 'on', at: 'soon' })).toBeNull();
    expect(readPushStatus({ state: 'on', at: AT, kind: 'weird' })).toEqual({ state: 'on', at: AT });
  });
});

describe('createWarnGate', () => {
  it('lets one message through an hour, per message', () => {
    let t = 0;
    const gate = createWarnGate(3_600_000, () => t);
    expect(gate('a')).toBe(true);
    expect(gate('a')).toBe(false);
    expect(gate('b')).toBe(true);
    t = 3_599_999;
    expect(gate('a')).toBe(false);
    t = 3_600_000;
    expect(gate('a')).toBe(true);
  });
});
