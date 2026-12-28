/**
 * accountDeviceList — every device this computer knows, one row each (the User Center's list, Dec 28 2026).
 *
 * Four lists used to say it in four places: the AASC Cloud account's devices, the phones and computers paired with
 * this one, the computers this one opens, and what is connected right now. One device could be in three of them. They
 * join by the account's own device id, which every one of them can carry: `AccountDevice.id`,
 * `PairedPhone.accountDeviceId` and `AccountMachine.deviceId`. A device paired with a code has no account id, so a
 * phone paired that way and also signed in to the account is two rows: nothing here can say they are one device, and
 * a name is not proof.
 *
 * Pure: no DOM, no store, no words.
 */
import type { AccountDevice } from '@/lib/cloudApi';
import { pairedDeviceKind, presenceDeviceKind, type DeviceKind } from '@/lib/deviceKind';
import type { PairedPhone } from '@/lib/mobilePairingApi';
import { accountRows, linkRecords, rowState, type AccountRow } from '@/lib/remoteComputerRows';
import type { AccountMachine, RemoteComputer, RemoteComputerCheck } from '@/types/electron';
import type { DevicePresence } from '@/types/websocket';

export interface DeviceRow {
  /**
   * One device, one key, for as long as it is listed: the account id when anything names one, so the key doesn't
   * change (and close an opened row) when the account's list arrives after the pairings.
   */
  key: string;
  name: string;
  kind: DeviceKind;
  /** This computer itself. */
  here: boolean;
  /** The device's id on the AASC Cloud account; null when nothing says it is on it. */
  accountId: string | null;
  /** What the account says about it; null while the account's list isn't read, too. */
  account: AccountDevice | null;
  /** Its pairing with this computer: it can open this one. */
  paired: PairedPhone | null;
  /** This computer's way into it, through the account; null for a phone. */
  remote: AccountRow | null;
  /** A computer this one opens by a pairing link. */
  link: RemoteComputer | null;
  /** Connected with the dashboard password only: nothing else knows this device. */
  presence: DevicePresence | null;
}

export interface DeviceSources {
  /** Null: not read, not signed in, or unreachable. */
  account: readonly AccountDevice[] | null;
  paired: readonly PairedPhone[];
  /** Ids of pairings a newer one replaced: never a row. */
  replaced: readonly string[];
  machines: readonly AccountMachine[] | null;
  computers: readonly RemoteComputer[] | null;
  checks: Readonly<Record<string, RemoteComputerCheck>>;
  presence: readonly DevicePresence[];
  /** Account ids just signed out: gone at once, before the next read confirms it. */
  gone?: ReadonlySet<string>;
}

const TABLET = /\bipad\b|\btablet\b/i;

/** A phone and a tablet are both `phone` to the account; the name tells them apart, as for a paired one. */
function accountDeviceKind(d: Pick<AccountDevice, 'kind' | 'platform' | 'name'>): DeviceKind {
  const phone = d.kind === 'phone' || (d.kind === null && (d.platform === 'ios' || d.platform === 'android'));
  if (!phone) return 'computer';
  return TABLET.test(d.name) ? 'tablet' : 'phone';
}

const empty = { here: false, accountId: null, account: null, paired: null, remote: null, link: null, presence: null } as const;

/** The computer this row opens, whichever way it is known. */
export function openedComputer(row: DeviceRow): RemoteComputer | null {
  return row.remote?.record ?? row.link;
}

/** Connected to this computer, or reached by it, right now. */
export function isRowOnline(row: DeviceRow, checks: DeviceSources['checks']): boolean {
  if (row.here || row.presence !== null || row.paired?.online === true) return true;
  const computer = openedComputer(row);
  return computer !== null && rowState(computer, checks[computer.id]) === 'online';
}

const KIND_ORDER: Record<DeviceKind, number> = { computer: 0, phone: 1, tablet: 2 };

function inOrder(rows: DeviceRow[], checks: DeviceSources['checks']): DeviceRow[] {
  const rank = (row: DeviceRow) => {
    if (row.here) return -1;
    // Computers you can open now come first; phones and tablets keep their place whether online or not.
    return row.kind === 'computer' ? (isRowOnline(row, checks) ? 0 : 0.5) : KIND_ORDER[row.kind];
  };
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

export function deviceRows(sources: DeviceSources): DeviceRow[] {
  const { checks, gone = new Set<string>() } = sources;
  const byAccount = new Map<string, DeviceRow>();
  const others: DeviceRow[] = [];
  const replaced = new Set(sources.replaced);

  for (const account of sources.account ?? []) {
    if (gone.has(account.id)) continue;
    byAccount.set(account.id, {
      ...empty, key: `acct:${account.id}`, name: account.name, kind: accountDeviceKind(account),
      here: account.current, accountId: account.id, account,
    });
  }
  const self = sources.machines?.find((m) => m.current);
  if (self && !byAccount.has(self.deviceId)) {
    byAccount.set(self.deviceId, {
      ...empty, key: `acct:${self.deviceId}`, name: self.name, kind: 'computer', here: true, accountId: self.deviceId,
    });
  }

  for (const remote of accountRows(sources.machines, sources.computers)) {
    const id = remote.machineId;
    const known = id === null ? undefined : byAccount.get(id);
    if (id !== null && (known === undefined || known.remote === null)) {
      // Signed out of the account a moment ago: only a computer this one still holds a record for stays.
      if (gone.has(id) && remote.record === null) continue;
      byAccount.set(id, { ...(known ?? { ...empty, key: `acct:${id}`, accountId: id }), name: remote.name, kind: 'computer', remote });
      continue;
    }
    others.push({ ...empty, key: `acct-link:${remote.key}`, name: remote.name, kind: 'computer', remote });
  }

  for (const paired of sources.paired) {
    if (paired.status !== 'active' || replaced.has(paired.id)) continue;
    const id = paired.accountDeviceId ?? null;
    const known = id === null ? undefined : byAccount.get(id);
    const kind = pairedDeviceKind(paired);
    if (id !== null && (known === undefined || known.paired === null)) {
      const base = known ?? { ...empty, key: `acct:${id}`, accountId: id };
      // The name given on this computer wins, whichever of its two records holds it.
      const name = known?.remote?.record?.name ?? paired.label;
      byAccount.set(id, { ...base, name, kind, paired });
      continue;
    }
    others.push({ ...empty, key: `pair:${paired.id}`, name: paired.label, kind, paired });
  }

  for (const link of linkRecords(sources.computers)) {
    others.push({ ...empty, key: `link:${link.id}`, name: link.name, kind: 'computer', link });
  }
  for (const d of sources.presence) {
    // An older server doesn't say `paired`; this page and its server ship together, so absent means not paired.
    if (d.isLocal || d.paired === true || d.connections === 0) continue;
    others.push({ ...empty, key: `seen:${d.clientId}`, name: d.label, kind: presenceDeviceKind(d), presence: d });
  }
  return inOrder([...byAccount.values(), ...others], checks);
}

/** What removing a row has to end. In the order it is done: what can open this computer goes first. */
export interface RemovalPlan {
  /** Its pairing here. */
  pairedId: string | null;
  /** The record this computer opens it with. */
  recordId: string | null;
  /** Its sign-in to the account. */
  accountId: string | null;
}

/**
 * Null: there is nothing to remove (this computer, or a browser that is only signed in with the password).
 * `signedIn` false: this computer has no account to sign it out with, so the plan leaves that part out.
 */
export function removalPlan(row: DeviceRow, signedIn: boolean): RemovalPlan | null {
  if (row.here) return null;
  const plan = {
    pairedId: row.paired?.id ?? null,
    recordId: openedComputer(row)?.id ?? null,
    accountId: signedIn && row.link === null ? row.accountId : null,
  };
  return plan.pairedId === null && plan.recordId === null && plan.accountId === null ? null : plan;
}
