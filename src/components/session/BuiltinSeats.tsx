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
 *
 * Dec 16 2026: Agenda shows its one agent the same way (a Claude button; no "last used" fill with nothing to choose
 * between), and while the Global seat runs a last row starts another Global central ("Global 2", "Global 3"…), so
 * several can run at once.
 */
import { useState } from 'react';
import { ClaudeIcon, CodexIcon } from '@/components/layout/CliBrandIcons';
import {
  requestAnotherGlobal, SEAT_CLIS, SEAT_NAMES, useBuiltinSeat, useBuiltinSeatsOffered, type SeatCli,
} from '@/hooks/useBuiltinSeat';
import type { BuiltinSeatId } from '@/types';
import styles from '@/styles/modules/BuiltinSeats.module.css';

const GLYPHS: Record<BuiltinSeatId, string> = { global: '★', agenda: '☑', cleanup: '⌫' };
const CLI_NAMES: Record<SeatCli, string> = { claude: 'Claude', codex: 'Codex' };
const CLI_ICONS: Record<SeatCli, React.ReactNode> = { claude: <ClaudeIcon size={13} />, codex: <CodexIcon size={13} /> };

/** One row: the seat's name, then one start button per agent, each sending its own `cli`. */
function ChoiceRow({ name, shown = name, glyph, clis, starting, error, lastCli, onStart }: {
  /** The seat in the buttons' names ("Start Global with Claude"). */
  name: string;
  /** What the row shows, when it differs from `name` ("Another Global"). */
  shown?: string;
  glyph: string;
  clis: readonly SeatCli[];
  starting: boolean;
  error: string | undefined;
  /** The agent it last ran with: filled. Only where there is a choice. */
  lastCli: SeatCli | null;
  onStart: (cli: SeatCli) => void;
}) {
  const verb = error ? 'Retry' : 'Start';
  const marked = clis.length > 1 ? lastCli : null;
  return (
    <div className={styles.choiceRow} role="group" aria-label={`Start ${name} session`} title={error ? `${name} did not start: ${error}` : undefined}>
      <span className={styles.choiceName}>
        <span aria-hidden="true">{glyph}</span>
        <span className={styles.name}>{shown}</span>
        {error && <span className={styles.failed}>Failed</span>}
      </span>
      <span className={styles.choices}>
        {clis.map((cli) => (
          <button
            key={cli}
            type="button"
            className={cli === marked ? `${styles.choice} ${styles.lastUsed}` : styles.choice}
            disabled={starting}
            aria-label={`${verb} ${name} with ${CLI_NAMES[cli]}`}
            title={`${verb} ${name} with ${CLI_NAMES[cli]}${cli === marked ? ' (last used)' : ''}`}
            onClick={() => onStart(cli)}
          >
            {CLI_ICONS[cli]}
            <span>{starting ? 'Starting…' : CLI_NAMES[cli]}</span>
          </button>
        ))}
      </span>
    </div>
  );
}

function SeatRow({ seat, onOpen }: { seat: BuiltinSeatId; onOpen: (id: string) => void }) {
  const { sessionId, starting, error, startWith, lastCli } = useBuiltinSeat(seat);
  // A running seat the room filter hides is still reachable from its own room.
  if (sessionId !== null) return null;
  return (
    <ChoiceRow
      name={SEAT_NAMES[seat]}
      glyph={GLYPHS[seat]}
      clis={SEAT_CLIS[seat]}
      starting={starting}
      error={error}
      lastCli={lastCli}
      onStart={(cli) => void startWith(cli).then((id) => { if (id) onOpen(id); })}
    />
  );
}

/** Dec 16 2026: while the Global seat runs, one more Global ("Global 2", "Global 3"…) in one click. */
function AnotherGlobalRow({ onOpen }: { onOpen: (id: string) => void }) {
  const { sessionId } = useBuiltinSeat('global');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  if (sessionId === null) return null;
  const start = (cli: SeatCli) => {
    if (starting) return;
    setStarting(true);
    setError(undefined);
    void requestAnotherGlobal(cli).then((made) => {
      setStarting(false);
      if ('sessionId' in made) onOpen(made.sessionId);
      else setError(made.error);
    });
  };
  return (
    <ChoiceRow
      name="another Global"
      shown="Another Global"
      glyph={GLYPHS.global}
      clis={SEAT_CLIS.global}
      starting={starting}
      error={error}
      lastCli={null}
      onStart={start}
    />
  );
}

export default function BuiltinSeats({ onOpen }: { onOpen: (id: string) => void }) {
  if (!useBuiltinSeatsOffered()) return null;
  return (
    <>
      <SeatRow seat="global" onOpen={onOpen} />
      <SeatRow seat="agenda" onOpen={onOpen} />
      <SeatRow seat="cleanup" onOpen={onOpen} />
      <AnotherGlobalRow onOpen={onOpen} />
    </>
  );
}
