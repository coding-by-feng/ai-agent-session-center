/**
 * TerminalMoreMenu — the terminal bar's "More" (Dec 24 2026): the actions you don't need while reading, by name. Clone,
 * fork, restart and pop out looked alike as icons in a row.
 */
import { useMemo, useState } from 'react';
import Menu, { type MenuItem, type MenuSection } from '@/components/ui/Menu';
import { ChevronDownIcon } from '@/components/ui/icons';
import { tooltips } from '@/lib/tooltips';
import { useAgentSwitch } from './SwitchAgentMenu';
import { AutoScrollIcon, ClearIcon, CloneIcon, ForkIcon, MakeCentralIcon, PopOutIcon, ReaderIcon, RefreshIcon, RestartIcon, SwitchIcon } from './terminalIcons';
import styles from '@/styles/modules/Terminal.module.css';

/** Each action is left out without its handler. */
export interface TerminalMoreMenuProps {
  autoScrollEnabled: boolean;
  onToggleAutoScroll?: () => void;
  onRefreshOutput?: () => void;
  onClearOutput?: () => void;
  onRestart?: () => void;
  restartPending: boolean;
  switchAgentSessionId?: string;
  /** Relaunch it as a Global central, in the same conversation (lib/makeGlobalCentral.ts). */
  onMakeGlobalCentral?: () => void;
  onClone?: () => void;
  onFork?: () => void;
  onPopOut?: () => void;
  onToggleReader?: () => void;
  readerOpen: boolean;
}

const action = (id: string, label: string, hint: string, icon: React.ReactNode, onSelect: (() => void) | undefined, disabled = false): MenuItem[] =>
  (onSelect ? [{ kind: 'action', id, label, hint, icon, onSelect, disabled }] : []);

export default function TerminalMoreMenu(props: TerminalMoreMenuProps) {
  const {
    autoScrollEnabled, onToggleAutoScroll, onRefreshOutput, onClearOutput, onRestart, restartPending, switchAgentSessionId, onMakeGlobalCentral,
    onClone, onFork, onPopOut, onToggleReader, readerOpen,
  } = props;
  const agents = useAgentSwitch(switchAgentSessionId);
  const [choosingAgent, setChoosingAgent] = useState(false);
  const busy = restartPending || !!agents?.pending;

  const actions = useMemo<MenuSection[]>(() => [
    {
      id: 'output',
      items: [
        ...action('auto-scroll', `Auto-scroll: ${autoScrollEnabled ? 'on' : 'off'}`,
          (autoScrollEnabled ? tooltips.termAutoScrollOn : tooltips.termAutoScrollOff).description, <AutoScrollIcon enabled={autoScrollEnabled} />, onToggleAutoScroll),
        ...action('refresh', 'Refresh the screen', tooltips.termRefresh.description, <RefreshIcon />, onRefreshOutput),
        ...action('clear', 'Clear output', tooltips.termClear.description, <ClearIcon />, onClearOutput),
      ],
    },
    {
      id: 'session',
      items: [
        ...action('restart', 'Restart session', tooltips.termRestart.description, <RestartIcon />, onRestart, restartPending),
        ...(agents ? [{
          kind: 'action' as const, id: 'switch-agent', label: 'Switch agent', hint: 'Go on in another agent, with a summary of this conversation.',
          icon: <SwitchIcon />, stays: true, disabled: agents.pending, onSelect: () => setChoosingAgent(true),
        }] : []),
        ...action('make-global-central', 'Make Global Central', tooltips.termMakeGlobalCentral.description, <MakeCentralIcon />, onMakeGlobalCentral, restartPending),
        ...action('clone', 'Clone session', tooltips.termClone.description, <CloneIcon />, onClone),
        ...action('fork', 'Fork session', tooltips.termFork.description, <ForkIcon />, onFork),
      ],
    },
    {
      id: 'view',
      items: [
        ...action('pop-out', 'Pop out to a window', tooltips.termPopOut.description, <PopOutIcon />, onPopOut),
        ...action('formatted', readerOpen ? 'Back to the terminal' : 'Formatted view', tooltips.termReader.description, <ReaderIcon />, onToggleReader),
      ],
    },
  ], [autoScrollEnabled, onToggleAutoScroll, onRefreshOutput, onClearOutput, onRestart, restartPending, agents, onMakeGlobalCentral, onClone, onFork, onPopOut, onToggleReader, readerOpen]);

  if (actions.every((section) => section.items.length === 0)) return null;
  return (
    <Menu
      label="More terminal actions"
      triggerLabel="More terminal actions"
      sections={choosingAgent && agents ? [agents.section] : actions}
      look="roomy"
      onOpen={() => setChoosingAgent(false)}
      plainTrigger={{
        className: `${styles.toolbarBtn} ${styles.moreBtn}`,
        content: <>More<ChevronDownIcon /></>,
        busy,
      }}
    />
  );
}
