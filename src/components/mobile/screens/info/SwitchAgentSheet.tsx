/**
 * SwitchAgentSheet — the phone's Switch agent (Dec 15 2026), the desktop toolbar's SwitchAgentMenu as a sheet: restart
 * this session on another agent CLI with a handoff of the conversation so far (src/lib/agentSwitch.ts). A pick asks
 * first, since the agent running now stops. The Mac decides (`POST /sessions/:id/switch-agent`) and refuses what the
 * desktop menu greys out; this sheet shows the same reasons ahead of time.
 */
import { useEffect, useState } from 'react';
import { ConfirmSheet, ListRow, ListSection, Sheet } from '../../kit';
import { useEnabledAgentsStore } from '@/stores/enabledAgentsStore';
import { useSessionStore } from '@/stores/sessionStore';
import { showToast } from '@/components/ui/ToastContainer';
import { AGENT_KINDS, agentKindInfo, type AgentKind } from '@/lib/agentKinds';
import { currentAgent, requestAgentSwitch, switchBlockedReason } from '@/lib/agentSwitch';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import type { Session } from '@/types';

const FIT = ['fit'] as const;

export default function SwitchAgentSheet({ session, open, onClose }: { session: Session; open: boolean; onClose: () => void }) {
  const enabledClis = useEnabledAgentsStore((s) => s.enabledClis);
  const [target, setTarget] = useState<AgentKind | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) void useEnabledAgentsStore.getState().load();
  }, [open]);

  const from = currentAgent(session);
  if (!from) return null;
  const fromLabel = agentKindInfo(from).label;
  const name = sessionDisplayTitle(session);

  const confirm = async () => {
    if (!target || busy) return;
    const toLabel = agentKindInfo(target).label;
    setBusy(true);
    try {
      const result = await requestAgentSwitch(session.sessionId, target);
      const live = sessionDisplayTitle(useSessionStore.getState().sessions.get(session.sessionId) ?? session);
      if (!result.ok) showToast(`${live}: ${result.error}`, 'error');
      else if (result.promptSent) showToast(`${live}: switched to ${toLabel}; it was sent the handoff`, 'success');
      else showToast(`${live}: switched to ${toLabel}, but the handoff wasn’t sent. Ask it to read the handoff in AASC’s data folder.`, 'warning');
    } finally {
      setBusy(false);
      setTarget(null);
      onClose();
    }
  };

  return (
    <>
      <Sheet open={open && target === null} onClose={onClose} title="Switch agent" detents={FIT} testId="switch-agent-sheet">
        <ListSection header={`Now: ${fromLabel}`} footer="It gets a handoff of the conversation so far. Switching back resumes the earlier agent’s own conversation.">
          {AGENT_KINDS.filter((a) => a.id !== from).map((a) => {
            const blocked = switchBlockedReason(session.status, a.id, enabledClis);
            return (
              <ListRow
                key={a.id}
                title={a.label}
                subtitle={`Stop ${fromLabel} and continue in ${a.label}`}
                disabledReason={blocked ?? undefined}
                chevron={blocked === null}
                onClick={() => setTarget(a.id)}
              />
            );
          })}
        </ListSection>
      </Sheet>
      <ConfirmSheet
        open={open && target !== null}
        title={target ? `Switch to ${agentKindInfo(target).label}?` : 'Switch agent?'}
        message={target ? `${fromLabel} stops in “${name}”, and ${agentKindInfo(target).label} starts in its place.` : ''}
        confirmLabel="Switch"
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => { if (!busy) setTarget(null); }}
      />
    </>
  );
}
