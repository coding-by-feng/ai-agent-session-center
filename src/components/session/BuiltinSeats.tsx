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
 *
 * Dec 16 2026 (v2): the rows are gone. CENTRAL's header has one + that starts a Global central with Claude or Codex:
 * the Global seat when it is not running, else one more ("Global 2"…), with no limit. Agenda starts from the AGENDA
 * tab's Ask Agenda button; Cleanup has no start button any more (a Global can be asked to tidy sessions), and a
 * running Agenda or Cleanup card stays in the frame as before.
 *
 * Dec 17 2026: OpenCode joins the menu once its hooks are on (`useLaunchers`, as every launch menu): an OpenCode
 * started without them never links to its card. Its central gets AASC's tools from OPENCODE_CONFIG_CONTENT.
 */
import { useState } from 'react';
import { ClaudeIcon, CodexIcon, OpenCodeIcon } from '@/components/layout/CliBrandIcons';
import Menu, { type MenuItem } from '@/components/ui/Menu';
import { showToast } from '@/components/ui/ToastContainer';
import { requestAnotherGlobal, useBuiltinSeat, useBuiltinSeatsOffered, type SeatCli } from '@/hooks/useBuiltinSeat';
import { useLaunchers } from '@/stores/enabledAgentsStore';
import styles from '@/styles/modules/BuiltinSeats.module.css';

const CLI_NAMES: Record<SeatCli, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
const CLI_ICONS: Record<SeatCli, React.ReactNode> = {
  claude: <ClaudeIcon size={13} />,
  codex: <CodexIcon size={13} />,
  opencode: <OpenCodeIcon size={13} />,
};
const ALL_CLIS: readonly SeatCli[] = ['claude', 'codex', 'opencode'];
const NAME = 'New Global central';

/** The + in CENTRAL's header: pick an agent, get a Global central. */
export default function BuiltinSeats({ onOpen }: { onOpen: (id: string) => void }) {
  const offered = useBuiltinSeatsOffered();
  const seat = useBuiltinSeat('global');
  const launchers = useLaunchers();
  const [another, setAnother] = useState<{ starting: boolean; error?: string }>({ starting: false });
  if (!offered) return null;

  const starting = seat.starting || another.starting;
  const error = another.error ?? (seat.sessionId === null ? seat.error : undefined);
  const start = (cli: SeatCli): void => {
    if (starting) return;
    if (seat.sessionId === null) {
      setAnother({ starting: false });
      void seat.startWith(cli).then((id) => { if (id) onOpen(id); });
      return;
    }
    setAnother({ starting: true });
    void requestAnotherGlobal(cli).then((made) => {
      if ('sessionId' in made) {
        setAnother({ starting: false });
        onOpen(made.sessionId);
      } else {
        setAnother({ starting: false, error: made.error });
        showToast(`Global did not start: ${made.error}`, 'error', 6000);
      }
    });
  };
  const offeredClis = ALL_CLIS.filter((cli) => launchers.some((l) => l.kind === cli));
  const last = seat.lastCli !== null && offeredClis.includes(seat.lastCli) ? seat.lastCli : null;
  const order: SeatCli[] = last === null ? offeredClis : [last, ...offeredClis.filter((cli) => cli !== last)];
  const items: MenuItem[] = order.map((cli) => ({
    kind: 'action',
    id: cli,
    label: CLI_NAMES[cli],
    icon: CLI_ICONS[cli],
    hint: `Start a Global central with ${CLI_NAMES[cli]}`,
    onSelect: () => start(cli),
  }));
  const agents = offeredClis.map((cli) => CLI_NAMES[cli]);
  const choice = agents.length > 1 ? `${agents.slice(0, -1).join(', ')} or ${agents[agents.length - 1]}` : agents.join('');
  const title = starting ? 'Starting a Global central…' : error ? `${NAME}: the last one did not start: ${error}` : `${NAME}: ${choice}`;
  return (
    <Menu
      label="Start a Global central with"
      triggerLabel={NAME}
      sections={[{ id: 'agents', title: 'Start a Global central with', items }]}
      align="end"
      plainTrigger={{
        className: error && !starting ? `${styles.plus} ${styles.plusFailed}` : styles.plus,
        content: <span aria-hidden="true">{starting ? '…' : '+'}</span>,
        title,
        held: starting,
        busy: starting,
      }}
    />
  );
}
