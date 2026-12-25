/**
 * remoteCardHost — how SessionTabCard acts for another computer's session (Dec 25 2026). Each act is there only when that
 * computer's level for people allows it (`levelAllows`; it checks again), so the card draws no button it would refuse.
 * Pin and rename show at once and are corrected by the next read; Kill asks first (RemoteKillModal).
 */
import type { ReactNode } from 'react';
import { levelAllows, type ComputerLevel, type ComputerSessionRow } from '@/lib/computersApi';
import { changeRow } from '@/stores/computerControlStore';
import { useRemoteRailStore } from '@/stores/remoteRailStore';
import { useUiStore } from '@/stores/uiStore';
import RemotePromptPeek from './RemotePromptPeek';
import { runRemoteAct } from './runRemoteAct';
import type { Session } from '@/types';

export const REMOTE_KILL_MODAL = 'remote-session-kill';

export interface CardHost {
  computerId: string;
  computerName: string;
  /** Which list the card is in: its test id, and what its second line names (its computer in this one's frames). */
  place: 'card' | 'pinned' | 'recent';
  pathNoun?: string;
  queueCount: number;
  canMove: boolean;
  peek: ReactNode;
  onPin?: () => void;
  onProceed?: () => void;
  onKill?: () => void;
  onRename?: (title: string) => void;
}

/** Acts still being asked, so a second click on the same button sends nothing more. */
const asking = new Set<string>();

/** Changes a row here at once, asks that computer, and puts the row back if it refuses. */
export async function patchAndAct(
  computerId: string, row: ComputerSessionRow, patch: Partial<ComputerSessionRow>,
  action: Parameters<typeof runRemoteAct>[2], args: Record<string, unknown> = {},
): Promise<void> {
  const key = JSON.stringify([computerId, row.id, action, args]);
  if (asking.has(key)) return;
  asking.add(key);
  try {
    await changeRow(row, computerId, patch, () => runRemoteAct(computerId, row.id, action, args));
  } finally {
    asking.delete(key);
  }
}

export function remoteCardHost({ computerId, computerName, session, row, level: listLevel, place = 'card' }: {
  computerId: string;
  computerName: string;
  session: Session;
  row: ComputerSessionRow | null;
  level: ComputerLevel | null;
  place?: CardHost['place'];
}): CardHost {
  const base: CardHost = {
    computerId, computerName, place, canMove: false,
    ...(place === 'card' ? {} : { pathNoun: 'Computer' }),
    queueCount: row?.queueCount ?? 0,
    peek: <RemotePromptPeek computerId={computerId} computerName={computerName} session={session} readable={row !== null} />,
  };
  // A team computer grants each session its own level.
  const level = row?.level ?? listLevel;
  if (!row || !level) return base;
  const act = levelAllows(level, 'act');
  return {
    ...base,
    canMove: act,
    ...(levelAllows(level, 'ask') ? { onProceed: () => void patchAndAct(computerId, row, { proceed: false }, 'proceed') } : {}),
    ...(act ? {
      onPin: () => void patchAndAct(computerId, row, { pinned: !row.pinned }, 'pin', { pinned: !row.pinned }),
      onRename: (title: string) => void patchAndAct(computerId, row, { title }, 'set_title', { title }),
    } : {}),
    ...(levelAllows(level, 'manage') ? {
      onKill: () => {
        useRemoteRailStore.getState().askKill({ computerId, computerName, sessionId: row.id, title: row.title });
        useUiStore.getState().openModal(REMOTE_KILL_MODAL);
      },
    } : {}),
  };
}
