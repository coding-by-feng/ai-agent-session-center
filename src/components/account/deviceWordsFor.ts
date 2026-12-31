/** What a device's row says under its name, in the person's language. */
import { isRowOnline, openedComputer, type DeviceRow } from '@/lib/accountDeviceList';
import type { Translate } from '@/lib/i18n';
import { formatConfirmCode } from '@/lib/mobilePairingApi';
import { needsConnect, rowState } from '@/lib/remoteComputerRows';
import type { RemoteComputerCheck } from '@/types/electron';
import { ago } from './words';

export interface DeviceLine {
  online: boolean;
  text: string;
  /** What the row's button does; null for none. */
  action: 'open' | 'connect' | null;
}

const join = (parts: readonly (string | null | false | undefined)[]) => parts.filter(Boolean).join(' · ');

function counted(t: Translate, key: 'uc.shared' | 'uc.needsYou', count: number | null | undefined): string | null {
  if (count == null || count <= 0) return null;
  return t(count === 1 ? `${key}.one` : key, { count });
}

/** It used this computer this lately: it is on, even when nothing answers at its own addresses. */
export const REACHED_LATELY_MS = 5 * 60_000;

/** Last time anything says it was used, newest first. */
function lastSeen(row: DeviceRow): number | null {
  const times = [row.paired?.lastSeenAt, row.account?.lastUsedAt, openedComputer(row)?.lastSeenAt].filter((at): at is number => typeof at === 'number' && at > 0);
  return times.length === 0 ? null : Math.max(...times);
}

export function deviceLine(t: Translate, row: DeviceRow, options: {
  checks: Readonly<Record<string, RemoteComputerCheck>>;
  connecting: boolean;
  /** Computers can be opened from here (the desktop app); a browser's rows have no button. */
  canOpen: boolean;
  now: number;
}): DeviceLine {
  const { checks, connecting, canOpen, now } = options;
  if (row.here) return { online: false, text: t('uc.thisComputer'), action: null };
  if (row.presence) return { online: true, text: join([t('uc.online'), t('uc.password')]), action: null };

  const online = isRowOnline(row, checks);
  const at = lastSeen(row);
  const seen = at === null ? t('uc.neverSeen') : t('uc.lastSeen', { time: ago(t, at, now) });
  const full = row.paired?.fullControl === true ? t('uc.fullControl') : null;

  const computer = openedComputer(row);
  if (computer) {
    const check = checks[computer.id];
    const state = rowState(computer, check);
    const again = row.remote !== null && row.remote.machineId !== null && needsConnect(computer, check);
    if (connecting) return { online: false, text: t('uc.connecting'), action: 'connect' };
    if (state === 'online') {
      return {
        online, action: 'open',
        text: join([t('uc.online'), counted(t, 'uc.shared', check?.sharedSessions), counted(t, 'uc.needsYou', check?.needsYou)]),
      };
    }
    if (state === 'pending') {
      return { online: false, action: null, text: t('uc.waitingThere', { code: computer.confirmCode ? formatConfirmCode(computer.confirmCode) : '—' }) };
    }
    const action = again ? 'connect' : state === 'revoked' ? null : 'open';
    if (state === 'revoked') return { online: false, action, text: t('uc.removedThere') };
    if (check?.pairAgain) return { online: false, action, text: t('uc.pairAgain') };
    // It is connected to this computer, though this one can't reach it.
    if (online) return { online, action, text: t('uc.online') };
    if (state === 'checking') return { online: false, action, text: t('uc.checking') };
    // Something answered at its address and doesn't accept this computer (removed there, or another box): the link has
    // ended, which says nothing about the computer being off (Dec 31 2026: such a row read "Offline").
    const usedHere = row.paired?.lastSeenAt ?? null;
    const lately = usedHere !== null && Math.abs(now - usedHere) < REACHED_LATELY_MS;
    const word = check?.unproved ? 'uc.linkEnded' : check?.refused ? 'uc.couldntConnect' : lately ? 'uc.cantReach' : 'uc.offline';
    return { online: false, action, text: join([t(word), at === null ? null : seen]) };
  }
  if (row.remote) {
    if (connecting) return { online: false, text: t('uc.connecting'), action: 'connect' };
    if (!row.remote.connectable) return { online: false, text: t('uc.signInThereAgain'), action: null };
    const used = at === null ? null : t('uc.lastUsed', { time: ago(t, at, now) });
    return { online, text: online ? t('uc.online') : join([t('uc.notConnected'), used]), action: canOpen ? 'connect' : null };
  }
  if (row.paired) return { online, text: join([online ? t('uc.online') : seen, full]), action: null };
  return { online: false, text: join([t('uc.onAccount'), at === null ? null : t('uc.lastUsed', { time: ago(t, at, now) })]), action: null };
}
