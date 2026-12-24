/**
 * SwitchAgentMenu — "Switch agent" (Dec 11 2026), in the terminal's More menu and as the Lite Client's button: restart this card on another agent CLI
 * (Claude Code, Codex, OpenCode, Antigravity) with a handoff of the conversation so far. See src/lib/agentSwitch.ts.
 * Full edition only: DetailPanel leaves it out in Lite.
 */
import { useEffect, useState } from 'react';
import Menu, { type MenuSection } from '@/components/ui/Menu';
import { showToast } from '@/components/ui/ToastContainer';
import { useSessionStore } from '@/stores/sessionStore';
import { useEnabledAgentsStore } from '@/stores/enabledAgentsStore';
import { AGENT_KINDS, agentKindInfo } from '@/lib/agentKinds';
import { currentAgent, requestAgentSwitch, switchBlockedReason, switchConfirmMessage } from '@/lib/agentSwitch';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { SwitchIcon } from './terminalIcons';
import styles from '@/styles/modules/Terminal.module.css';

export interface AgentSwitch {
  section: MenuSection;
  pending: boolean;
}

/** The agents this card can go on with; null while it has none to switch from. */
export function useAgentSwitch(sessionId: string | undefined): AgentSwitch | null {
  const session = useSessionStore((s) => (sessionId ? s.sessions.get(sessionId) : undefined));
  const enabledClis = useEnabledAgentsStore((s) => s.enabledClis);
  const [pending, setPending] = useState(false);
  useEffect(() => { void useEnabledAgentsStore.getState().load(); }, []);

  const from = currentAgent(session);
  if (!sessionId || !session || !from) return null;
  const fromLabel = agentKindInfo(from).label;

  const pick = async (to: typeof AGENT_KINDS[number]['id']) => {
    const live = useSessionStore.getState().sessions.get(sessionId);
    const name = sessionDisplayTitle(live);
    const toLabel = agentKindInfo(to).label;
    if (!window.confirm(switchConfirmMessage(name, fromLabel, toLabel))) return;
    setPending(true);
    try {
      const result = await requestAgentSwitch(sessionId, to);
      if (!result.ok) { showToast(`${name}: ${result.error}`, 'error'); return; }
      showToast(result.promptSent
        ? `${name}: switched to ${toLabel}; it was sent the handoff`
        : `${name}: switched to ${toLabel}, but the handoff prompt wasn’t sent. Ask it to read the handoff in AASC’s data folder.`,
      result.promptSent ? 'success' : 'warning');
    } finally {
      setPending(false);
    }
  };

  const section: MenuSection = {
    id: 'agents',
    title: `Now: ${fromLabel}`,
    items: AGENT_KINDS.filter((a) => a.id !== from).map((a) => {
      const blocked = switchBlockedReason(session.status, a.id, enabledClis);
      return {
        kind: 'action' as const,
        id: a.id,
        label: a.label,
        hint: blocked ?? `Stop ${fromLabel} and continue in ${a.label}`,
        disabled: !!blocked,
        onSelect: () => { void pick(a.id); },
      };
    }),
  };
  return { section, pending };
}

export default function SwitchAgentMenu({ sessionId }: { sessionId: string }) {
  const choices = useAgentSwitch(sessionId);
  if (!choices) return null;

  return (
    <Menu
      label="Switch agent"
      triggerLabel="Switch agent"
      sections={[choices.section]}
      align="end"
      plainTrigger={{ className: styles.toolbarBtn, content: <SwitchIcon />, title: 'Switch agent', held: choices.pending, busy: choices.pending }}
    />
  );
}
