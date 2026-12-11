/**
 * SwitchAgentMenu — the terminal toolbar's "Switch agent" (Dec 11 2026): restart this card on another agent CLI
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
import styles from '@/styles/modules/Terminal.module.css';

function SwitchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h13" /><polyline points="14 4 17 7 14 10" />
      <path d="M20 17H7" /><polyline points="10 14 7 17 10 20" />
    </svg>
  );
}

export default function SwitchAgentMenu({ sessionId }: { sessionId: string }) {
  const session = useSessionStore((s) => s.sessions.get(sessionId));
  const enabledClis = useEnabledAgentsStore((s) => s.enabledClis);
  const [pending, setPending] = useState(false);
  useEffect(() => { void useEnabledAgentsStore.getState().load(); }, []);

  const from = currentAgent(session);
  if (!session || !from) return null;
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

  const sections: MenuSection[] = [{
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
  }];

  return (
    <Menu
      label="Switch agent"
      triggerLabel="Switch agent"
      sections={sections}
      align="end"
      plainTrigger={{ className: styles.toolbarBtn, content: <SwitchIcon />, title: 'Switch agent', held: pending, busy: pending }}
    />
  );
}
