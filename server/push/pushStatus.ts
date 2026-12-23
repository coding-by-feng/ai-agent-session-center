// pushStatus.ts — what became of the last phone push, for the Mac's "Phone notifications" line (Dec 24 2026).
//
// Import-free of the store and timers: pure readings of one send. Until Dec 24 a refused push only reached the log
// (a backend without push keys answered `push_unconfigured` for days and nobody saw it), so the Mac now keeps the
// last outcome and the devices panel shows it. No title or session content is kept, only the kind and the time.

import type { PushKind } from './pushRules.js';

import type { PushState, PushStatus } from '../../src/lib/phonePushStatus.js';

export type { PushState, PushStatus } from '../../src/lib/phonePushStatus.js';
export { readPushStatus } from '../../src/lib/phonePushStatus.js';

/** What POST /v1/push/notify answers: phones that got it, phones it failed for, phones with notifications off. */
export interface PushDelivery {
  sent: number;
  failed: number;
  disabled: number;
}

/** The status a delivered push leaves. A sink that reports nothing (tests, an older sink) counts as delivered. */
export function pushStatusFromResult(result: PushDelivery | void | undefined, kind: PushKind, at: number): PushStatus {
  const state: PushState = !result || result.sent > 0
    ? 'on'
    : result.failed > 0
      ? 'error'
      : result.disabled > 0
        ? 'phones_off'
        : 'no_phones';
  return { state, at, kind };
}

/** The status a refused push leaves, from the cloud error's code. */
export function pushStatusFromError(err: unknown, kind: PushKind, at: number): PushStatus {
  const code = (err as { code?: unknown } | null)?.code;
  const state: PushState = code === 'push_unconfigured'
    ? 'unconfigured'
    : code === 'disconnected' || code === 'offline'
      ? 'not_connected'
      : 'error';
  return { state, at, kind };
}

/** One log line per distinct message per interval: a backend without push keys refused every push, one line each. */
export function createWarnGate(intervalMs: number, now: () => number = Date.now): (message: string) => boolean {
  const lastAt = new Map<string, number>();
  return (message) => {
    const t = now();
    const prev = lastAt.get(message);
    if (prev !== undefined && t - prev < intervalMs) return false;
    lastAt.set(message, t);
    return true;
  };
}
