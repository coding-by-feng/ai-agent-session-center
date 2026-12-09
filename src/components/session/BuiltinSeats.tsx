/**
 * BuiltinSeats — the rows CENTRAL shows for a built-in session that is not running (server/mcp/builtinSeats.ts).
 * A running one is an ordinary card of the frame, so nothing is drawn for it here.
 *
 * Dec 8 2026: Global and Cleanup can start with Claude or Codex: Start uses the agent it last ran with, and the ▾
 * beside it picks another (kept for the next start). Agenda runs Claude only, so it has no ▾.
 */
import Menu from '@/components/ui/Menu';
import { SEAT_CLIS, SEAT_NAMES, useBuiltinSeat, useBuiltinSeatsOffered, type SeatCli } from '@/hooks/useBuiltinSeat';
import type { BuiltinSeatId } from '@/types';
import styles from '@/styles/modules/BuiltinSeats.module.css';

const GLYPHS: Record<BuiltinSeatId, string> = { global: '★', agenda: '☑', cleanup: '⌫' };
const CLI_NAMES: Record<SeatCli, string> = { claude: 'Claude', codex: 'Codex' };

function SeatRow({ seat, onOpen }: { seat: BuiltinSeatId; onOpen: (id: string) => void }) {
  const { sessionId, starting, error, open, startWith, lastCli } = useBuiltinSeat(seat);
  // A running seat the room filter hides is still reachable from its own room.
  if (sessionId !== null) return null;
  const name = SEAT_NAMES[seat];
  const word = starting ? 'Starting…' : error ? 'Retry' : 'Start';
  const clis = SEAT_CLIS[seat];
  const current: SeatCli = lastCli ?? 'claude';
  const startButton = (
    <button
      type="button"
      className={styles.seat}
      disabled={starting}
      aria-label={`${word} ${name} session`}
      title={error ? `${name} did not start: ${error}` : `${word} ${name} session${clis.length > 1 ? ` with ${CLI_NAMES[current]}` : ''}`}
      onClick={() => void open().then((id) => { if (id) onOpen(id); })}
    >
      <span aria-hidden="true">{GLYPHS[seat]}</span>
      <span className={styles.name}>{name}</span>
      <span className={error ? styles.failed : styles.word}>{word}</span>
    </button>
  );
  if (clis.length < 2) return startButton;
  return (
    <div className={styles.seatRow}>
      {startButton}
      <Menu
        label={`Start ${name} with`}
        triggerLabel={`Start ${name} with another agent`}
        className={styles.agentMenu}
        align="end"
        sections={[{
          id: 'agent',
          title: `Start ${name} with`,
          items: clis.map((cli) => ({
            kind: 'radio' as const,
            id: cli,
            label: CLI_NAMES[cli],
            checked: cli === current,
            disabled: starting,
            onSelect: () => void startWith(cli).then((id) => { if (id) onOpen(id); }),
          })),
        }]}
      />
    </div>
  );
}

export default function BuiltinSeats({ onOpen }: { onOpen: (id: string) => void }) {
  if (!useBuiltinSeatsOffered()) return null;
  return (
    <>
      <SeatRow seat="global" onOpen={onOpen} />
      <SeatRow seat="agenda" onOpen={onOpen} />
      <SeatRow seat="cleanup" onOpen={onOpen} />
    </>
  );
}
