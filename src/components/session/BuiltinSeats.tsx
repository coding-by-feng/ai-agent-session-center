/**
 * BuiltinSeats — the rows CENTRAL shows for a built-in session that is not running (server/mcp/builtinSeats.ts).
 * A running one is an ordinary card of the frame, so nothing is drawn for it here.
 *
 * Dec 8 2026: Global and Cleanup can start with Claude or Codex. Agenda runs Claude only, so it has one Start.
 *
 * Dec 13 2026: Global and Cleanup show one start button per agent instead of Start + a ▾. A bare Start sent no
 * agent, so the server used the one it remembered for the seat (Codex), while the tooltip guessed Claude whenever
 * the old central was gone. Each button now sends its own `cli`: what is clicked is what starts. The agent the
 * seat last ran with, when the live list still knows it, gets the filled look.
 */
import { ClaudeIcon, CodexIcon } from '@/components/layout/CliBrandIcons';
import { SEAT_CLIS, SEAT_NAMES, useBuiltinSeat, useBuiltinSeatsOffered, type SeatCli } from '@/hooks/useBuiltinSeat';
import type { BuiltinSeatId } from '@/types';
import styles from '@/styles/modules/BuiltinSeats.module.css';

const GLYPHS: Record<BuiltinSeatId, string> = { global: '★', agenda: '☑', cleanup: '⌫' };
const CLI_NAMES: Record<SeatCli, string> = { claude: 'Claude', codex: 'Codex' };
const CLI_ICONS: Record<SeatCli, React.ReactNode> = { claude: <ClaudeIcon size={13} />, codex: <CodexIcon size={13} /> };

function SeatRow({ seat, onOpen }: { seat: BuiltinSeatId; onOpen: (id: string) => void }) {
  const { sessionId, starting, error, open, startWith, lastCli } = useBuiltinSeat(seat);
  // A running seat the room filter hides is still reachable from its own room.
  if (sessionId !== null) return null;
  const name = SEAT_NAMES[seat];
  const clis = SEAT_CLIS[seat];
  if (clis.length < 2) {
    const word = starting ? 'Starting…' : error ? 'Retry' : 'Start';
    return (
      <button
        type="button"
        className={styles.seat}
        disabled={starting}
        aria-label={`${word} ${name} session`}
        title={error ? `${name} did not start: ${error}` : `${word} ${name} session`}
        onClick={() => void open().then((id) => { if (id) onOpen(id); })}
      >
        <span aria-hidden="true">{GLYPHS[seat]}</span>
        <span className={styles.name}>{name}</span>
        <span className={error ? styles.failed : styles.word}>{word}</span>
      </button>
    );
  }
  const verb = error ? 'Retry' : 'Start';
  return (
    <div className={styles.choiceRow} role="group" aria-label={`Start ${name} session`} title={error ? `${name} did not start: ${error}` : undefined}>
      <span className={styles.choiceName}>
        <span aria-hidden="true">{GLYPHS[seat]}</span>
        <span className={styles.name}>{name}</span>
        {error && <span className={styles.failed}>Failed</span>}
      </span>
      <span className={styles.choices}>
        {clis.map((cli) => (
            <button
              key={cli}
              type="button"
              className={cli === lastCli ? `${styles.choice} ${styles.lastUsed}` : styles.choice}
              disabled={starting}
              aria-label={`${verb} ${name} with ${CLI_NAMES[cli]}`}
              title={`${verb} ${name} with ${CLI_NAMES[cli]}${cli === lastCli ? ' (last used)' : ''}`}
              onClick={() => void startWith(cli).then((id) => { if (id) onOpen(id); })}
            >
              {CLI_ICONS[cli]}
              <span>{starting ? 'Starting…' : CLI_NAMES[cli]}</span>
            </button>
        ))}
      </span>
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
