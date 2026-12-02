/**
 * BuiltinSeats — the rows CENTRAL shows for a built-in session that is not running (server/mcp/builtinSeats.ts).
 * A running one is an ordinary card of the frame, so nothing is drawn for it here.
 */
import { SEAT_NAMES, useBuiltinSeat, useBuiltinSeatsOffered } from '@/hooks/useBuiltinSeat';
import type { BuiltinSeatId } from '@/types';
import styles from '@/styles/modules/BuiltinSeats.module.css';

const GLYPHS: Record<BuiltinSeatId, string> = { global: '★', agenda: '☑' };

function SeatRow({ seat, onOpen }: { seat: BuiltinSeatId; onOpen: (id: string) => void }) {
  const { sessionId, starting, error, open } = useBuiltinSeat(seat);
  // A running seat the room filter hides is still reachable from its own room.
  if (sessionId !== null) return null;
  const name = SEAT_NAMES[seat];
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

export default function BuiltinSeats({ onOpen }: { onOpen: (id: string) => void }) {
  if (!useBuiltinSeatsOffered()) return null;
  return (
    <>
      <SeatRow seat="global" onOpen={onOpen} />
      <SeatRow seat="agenda" onOpen={onOpen} />
    </>
  );
}
