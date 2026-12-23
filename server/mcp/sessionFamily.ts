// sessionFamily.ts — who opened a session (Dec 23 2026): the AGENTS tab draws a session's family, the session that
// opened it above and the ones it opened below. Unlike a worker's ownership (workers.ts), which a person's typing or
// hands-off ends, this link is a fact of how the session began and stays.
//
// The session store installs the sink when it loads, so the MCP tools stamp the link without importing the store
// (their tests never load it).

import type { CentralKind } from '../../src/types/central.js';
import type { SessionFamilyVia } from '../../src/types/session.js';

/** The central (or the plain session's own seat) that opened a session. */
export interface OpenerRef {
  centralId: string;
  kind: CentralKind;
  /** The opener's terminal: how its card is found. */
  terminalId: string | null;
}

type Sink = (childTerminalId: string, opener: OpenerRef, at: number, via: SessionFamilyVia) => void;
let sink: Sink | null = null;

export function installSessionFamilySink(next: Sink | null): void {
  sink = next;
}

/** A central opened the session in `childTerminalId`. A no-op until the session store is loaded. */
export function noteOpenedBy(childTerminalId: string, opener: OpenerRef, at: number, via?: SessionFamilyVia): void {
  const how: SessionFamilyVia = via ?? (opener.kind === 'self' ? 'session' : 'worker');
  sink?.(childTerminalId, { centralId: opener.centralId, kind: opener.kind, terminalId: opener.terminalId }, at, how);
}
