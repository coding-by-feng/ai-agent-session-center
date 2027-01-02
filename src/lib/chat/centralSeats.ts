/** centralSeats.ts — the built-in central sessions a phone can start, and the agents that can run one. */
import { plainError } from '@/lib/requestJson';
import type { BuiltinSeatId } from '@/types/central';
import type { CentralCli } from '@/lib/macSettings';

export const CENTRAL_SEATS: readonly { seat: BuiltinSeatId; title: string; does: string }[] = [
  { seat: 'global', title: 'Global', does: 'Sees and drives all your sessions' },
  { seat: 'agenda', title: 'Agenda', does: 'Your agenda only' },
  { seat: 'cleanup', title: 'Cleanup', does: 'Suggests which sessions to close' },
];

export const CENTRAL_CLIS: readonly { cli: CentralCli; label: string }[] = [
  { cli: 'claude', label: 'Claude' }, { cli: 'codex', label: 'Codex' }, { cli: 'opencode', label: 'OpenCode' },
];

export const centralErrorText = (e: unknown): string => plainError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
