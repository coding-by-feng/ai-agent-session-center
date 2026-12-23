/**
 * pageCloudSession — the cloud session a page already runs (RESOURCES and AGENDA each own a
 * CloudSessionProvider), lent to Settings › Account (Dec 23 2026). Settings is mounted once in
 * App, outside those pages, so it cannot read their context: the page's CloudAccountButton
 * publishes its session here while it is mounted, and the Account tab uses it when there is one.
 * One status poll and one account epoch, so a sign-in or disconnect reaches the page at once.
 */
import { useSyncExternalStore } from 'react';
import type { CloudSession } from './cloudSession';

let held: { owner: symbol; session: CloudSession } | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Lend `session` (again, after each change) under `owner`. */
export function lendPageCloudSession(owner: symbol, session: CloudSession): void {
  held = { owner, session };
  notify();
}

/** Take the loan back, only if `owner` still holds it. */
export function returnPageCloudSession(owner: symbol): void {
  if (held?.owner !== owner) return;
  held = null;
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The session a page lends, or null when none does (Settings then runs its own). */
export function usePageCloudSession(): CloudSession | null {
  return useSyncExternalStore(subscribe, () => held?.session ?? null, () => null);
}
