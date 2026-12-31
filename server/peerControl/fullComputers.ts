/**
 * @module fullComputers
 * The paired computers whose people have Full control here (Dec 31 2026, docs/feature/server/peer-control.md): the top
 * level of peer-control.json, held in memory because the live connection asks on every broadcast.
 *
 * A computer in this set sees every session, shared or not, on its live connection and the session routes, over an
 * encrypted connection only. Whoever isn't in it (a phone, a password sign-in, a team member, a computer at any lower
 * level) is unaffected: sharing decides, as before. wiring.ts fills it at start and after every change of a level.
 */
import type { Session } from '../../src/types/index.js';
import { remoteSeesSession } from '../sessionVisibility.js';
import type { PeerGrant } from './records.js';

/** A team member's device follows its team's grants, whatever level it had as a paired computer; null: not a member's. */
export type MemberRuleOf = (computerId: string) => ((session: Session) => unknown) | null;

let full: ReadonlySet<string> = new Set();
let memberRuleOf: MemberRuleOf = () => null;

/** Reads the stored levels again. Returns the computers that gained or lost Full control. */
export function loadFullComputers(grants: readonly PeerGrant[], ruleOf: MemberRuleOf = () => null): string[] {
  memberRuleOf = ruleOf;
  const next = new Set(grants.filter((g) => (g.people ?? g.level) === 'full').map((g) => g.computerId));
  const changed = [...new Set([...full, ...next])].filter((id) => full.has(id) !== next.has(id));
  full = next;
  return changed;
}

/** Client id → computer, for the acts this server sends itself for a person at another computer (wiring.ts). */
const peerClients = new Map<string, string>();
export function notePeerClient(clientId: string, computerId: string): void {
  peerClients.set(clientId, computerId);
}

/**
 * May the person behind such an act still reach this session? Asked while their prompt waits for its turn, so the rules
 * are read each time: a team member's grants, Full control, else sharing.
 */
export function peerClientSees(clientId: string, session: Session | null | undefined): boolean {
  const computerId = peerClients.get(clientId);
  const rule = computerId === undefined ? null : memberRuleOf(computerId);
  if (rule) return session != null && rule(session) !== null;
  return remoteSeesSession(isFullComputer(computerId), session);
}

/** Does this paired computer have Full control now? No id: no. */
export function isFullComputer(computerId: string | null | undefined): boolean {
  return typeof computerId === 'string' && full.has(computerId) && memberRuleOf(computerId) === null;
}
