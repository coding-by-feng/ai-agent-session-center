// pageCloudSession.test.ts — the page lends its cloud session to Settings › Account (Dec 23 2026).
import { afterEach, describe, expect, it } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { CloudSession } from './cloudSession';
import { lendPageCloudSession, returnPageCloudSession, usePageCloudSession } from './pageCloudSession';

const session = (epoch: number): CloudSession => ({
  status: { state: 'disconnected', connection: null, lastError: null },
  epoch, current: () => epoch, refresh: () => undefined, changed: false, apply: () => undefined, loaded: true, error: null,
});
const a = Symbol('a');
const b = Symbol('b');
afterEach(() => { returnPageCloudSession(a); returnPageCloudSession(b); });

describe('pageCloudSession', () => {
  it('is null until a page lends, follows each new lend, and is null again once returned', () => {
    const { result } = renderHook(() => usePageCloudSession());
    expect(result.current).toBeNull();
    const first = session(1);
    act(() => lendPageCloudSession(a, first));
    expect(result.current).toBe(first);
    const next = session(2);
    act(() => lendPageCloudSession(a, next));
    expect(result.current).toBe(next);
    act(() => returnPageCloudSession(a));
    expect(result.current).toBeNull();
  });

  it('an old owner returning never clears a newer page’s loan', () => {
    const { result } = renderHook(() => usePageCloudSession());
    act(() => lendPageCloudSession(a, session(1)));
    const newer = session(2);
    act(() => lendPageCloudSession(b, newer));
    act(() => returnPageCloudSession(a));
    expect(result.current).toBe(newer);
  });
});
