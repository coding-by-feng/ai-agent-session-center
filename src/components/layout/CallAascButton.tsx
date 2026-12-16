/**
 * CallAascButton — the top header's 📞 **Call AASC** (Dec 9 2026): a voice call with AASC itself, whose Voice central
 * does the work across sessions, as the phone app's Sessions tab has had since Nov 2026 (`POST /api/voice/call` with no
 * session; voice-calls.md). Pressed while that call is live; a second click ends it.
 *
 * Offered where it can work: Full edition, a window that may use central sessions (`mcpStore.available`), and a page
 * that may use the microphone (`pageCanCall`). Dimmed while Codex's own voice holds the microphone. The server makes
 * the real checks (no Voice central chosen, no OpenAI key) and the corner panel says what it refused.
 *
 * Dec 16 2026: several Global centrals can run at once. With two or more running, the button opens a menu of them
 * (the current Voice central ticked); the pick is saved as the Voice central (`PUT /api/voice/settings`, this Mac
 * only, as Settings → Voice does) and the call starts. One or none: it calls at once, as before. The Cleanup seat is
 * a global central too, but it does not answer calls, so it is not offered.
 */
import { useEffect, useMemo, useState } from 'react';
import Tooltip from '@/components/ui/Tooltip';
import Menu, { type MenuItem } from '@/components/ui/Menu';
import { ClaudeIcon, CodexIcon, OpenCodeIcon } from '@/components/layout/CliBrandIcons';
import { PhoneIcon } from '@/components/ui/icons';
import { showToast } from '@/components/ui/ToastContainer';
import { IS_LITE } from '@/lib/edition';
import { tooltips } from '@/lib/tooltips';
import { pageCanCall } from '@/lib/voice/desktopCall';
import { centralCard } from '@/lib/sessionStrip';
import { useMcpStore } from '@/stores/mcpStore';
import { AASC_CALL_TARGET, useVoiceCallStore } from '@/stores/voiceCallStore';
import { codexVoiceSessionTitle, useAgentVoiceStore } from '@/stores/agentVoiceStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { CentralSummary } from '@/types';
import styles from '@/styles/modules/Header.module.css';

const VOICE_SETTINGS = '/api/voice/settings';

interface CallableGlobal { centralId: string; name: string; cli: CentralSummary['cli'] }

/** The running Global centrals a call may go to, oldest first, as one string so the list re-renders only when it changes. */
function useCallableGlobals(): CallableGlobal[] {
  const centrals = useMcpStore((s) => s.centrals);
  const key = useSessionStore((st) =>
    [...centrals.values()]
      .filter((c) => c.kind === 'global' && c.builtin !== 'cleanup')
      .filter((c) => {
        const card = centralCard(st.sessions.values(), c.centralId);
        return Boolean(card?.terminalId) && card?.status !== 'ended';
      })
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((c) => JSON.stringify([c.centralId, c.name ?? (c.builtin === 'global' ? 'Global Central' : 'Global'), c.cli]))
      .join('\n'),
  );
  return useMemo(
    () => (key === '' ? [] : key.split('\n').map((line) => {
      const [centralId, name, cli] = JSON.parse(line) as [string, string, CentralSummary['cli']];
      return { centralId, name, cli };
    })),
    [key],
  );
}

/** The Voice central chosen in Settings, read when there is a choice to show. */
function useChosenVoiceCentral(enabled: boolean): string | null {
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void fetch(VOICE_SETTINGS)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { data?: { brainCentralId?: unknown } } | null) => {
        const id = body?.data?.brainCentralId;
        if (live) setChosen(typeof id === 'string' ? id : null);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [enabled]);
  return chosen;
}

/** Saves the pick as the Voice central, then calls. A refused save starts no call to the wrong central. */
async function callThrough(centralId: string): Promise<void> {
  try {
    const res = await fetch(VOICE_SETTINGS, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brainCentralId: centralId }),
    });
    if (!res.ok) throw new Error(String(res.status));
  } catch {
    showToast('The call did not start: AASC could not set which Global answers.', 'error', 6000);
    return;
  }
  await useVoiceCallStore.getState().start(AASC_CALL_TARGET);
}

export default function CallAascButton() {
  const available = useMcpStore((s) => s.available === true);
  const active = useVoiceCallStore((s) => (s.phase === 'starting' || s.phase === 'live') && s.target?.sessionId === null);
  const codexOn = useAgentVoiceStore((s) => s.codexOn);
  const blockedBy = useSessionStore((st) => (active ? null : codexVoiceSessionTitle(codexOn, st.sessions)));
  const globals = useCallableGlobals();
  const choosing = !active && !blockedBy && globals.length > 1;
  const chosen = useChosenVoiceCentral(choosing);
  if (IS_LITE || !available || !pageCanCall()) return null;

  if (choosing) {
    const items: MenuItem[] = globals.map((g) => ({
      kind: 'radio',
      id: g.centralId,
      label: g.name,
      icon: g.cli === 'codex' ? <CodexIcon size={13} /> : g.cli === 'opencode' ? <OpenCodeIcon size={13} /> : <ClaudeIcon size={13} />,
      hint: `Call ${g.name}: it answers calls from now on`,
      checked: g.centralId === chosen,
      onSelect: () => void callThrough(g.centralId),
    }));
    return (
      <Menu
        label="Call which Global?"
        triggerLabel={tooltips.callAasc.label}
        sections={[{ id: 'globals', title: 'Call which Global?', items }]}
        align="end"
        plainTrigger={{
          className: styles.headerIconBtn,
          content: <PhoneIcon width={16} height={16} />,
          title: `${tooltips.callAasc.label}: ${globals.length} Global sessions are running, choose one`,
        }}
      />
    );
  }

  const tip = blockedBy
    ? { label: tooltips.termCallBlocked.label, description: `Codex voice is on in ${blockedBy}. Turn it off with 🎙 there to call.` }
    : active ? tooltips.callAascEnd : tooltips.callAasc;
  const onClick = () => {
    if (blockedBy) return;
    const store = useVoiceCallStore.getState();
    if (active) store.end();
    else void store.start(AASC_CALL_TARGET);
  };
  return (
    <Tooltip {...tip}>
      <button
        type="button"
        className={styles.headerIconBtn}
        onClick={onClick}
        aria-label={tip.label}
        aria-pressed={active}
        aria-disabled={blockedBy ? true : undefined}
        data-active={active || undefined}
      >
        <PhoneIcon filled={active} width={16} height={16} />
      </button>
    </Tooltip>
  );
}
