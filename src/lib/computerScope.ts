/**
 * computerScope.ts — which computers' sessions the session strip shows, and how the keyboard steps through them
 * (plan Part B, Dec 19 2026). Pure, over the strip's Computer filter (remoteStrip.ts).
 *
 *   All · This Mac · Mac mini 2 · MacBook Air
 *
 * The scope row draws `scopeChoices`; ⇧⌘] / ⇧⌘[ move through them (`stepScope`); the Switch panel's 1–9 pick the
 * nth allowed computer (`digitScope`). Only allowed (`active`) computers count: one waiting for Allow has no
 * sessions to show.
 */
import { computerFilterOf, resolveComputerFilter, type ComputerFilter } from './remoteStrip';

export interface ScopeComputer {
  id: string;
  name: string;
  status: 'pending' | 'active' | 'revoked';
}

export interface ScopeChoice {
  filter: ComputerFilter;
  label: string;
  /** Sessions there waiting on the person; 0 for All and This Mac (their own cards say so). */
  needsYou: number;
}

function allowed(computers: readonly ScopeComputer[]): ScopeComputer[] {
  return computers.filter((c) => c.status === 'active');
}

export function scopeChoices(
  computers: readonly ScopeComputer[],
  checks: Readonly<Record<string, { needsYou?: number | null } | undefined>>,
): ScopeChoice[] {
  return [
    { filter: 'all', label: 'All', needsYou: 0 },
    { filter: 'local', label: 'This Mac', needsYou: 0 },
    ...allowed(computers).map((c) => ({ filter: computerFilterOf(c.id), label: c.name, needsYou: checks[c.id]?.needsYou ?? 0 })),
  ];
}

/** The next (1) or previous (-1) choice, wrapping. */
export function stepScope(current: ComputerFilter, computers: readonly ScopeComputer[], dir: 1 | -1): ComputerFilter {
  const order = scopeChoices(computers, {}).map((c) => c.filter);
  const ids = allowed(computers).map((c) => c.id);
  const at = Math.max(0, order.indexOf(resolveComputerFilter(current, ids)));
  if (order.length <= 2 && ids.length === 0) return 'all';
  return order[(at + dir + order.length) % order.length];
}

/** The allowed computers' ids, in order: what the Switch panel numbers 1, 2, 3… */
export function numberedComputerIds(computers: readonly ScopeComputer[]): string[] {
  return allowed(computers).map((c) => c.id);
}

/** The nth allowed computer (1-based), or null. */
export function digitScope(digit: number, computers: readonly ScopeComputer[]): ComputerFilter | null {
  const pick = allowed(computers)[digit - 1];
  return digit >= 1 && pick ? computerFilterOf(pick.id) : null;
}
