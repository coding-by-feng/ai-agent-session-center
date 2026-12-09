/**
 * CallAascButton — the top header's 📞 **Call AASC** (Dec 9 2026): a voice call with AASC itself, whose Voice central
 * does the work across sessions, as the phone app's Sessions tab has had since Nov 2026 (`POST /api/voice/call` with no
 * session; voice-calls.md). Pressed while that call is live; a second click ends it.
 *
 * Offered where it can work: Full edition, a window that may use central sessions (`mcpStore.available`), and a page
 * that may use the microphone (`pageCanCall`). Dimmed while Codex's own voice holds the microphone. The server makes
 * the real checks (no Voice central chosen, no OpenAI key) and the corner panel says what it refused.
 */
import Tooltip from '@/components/ui/Tooltip';
import { PhoneIcon } from '@/components/ui/icons';
import { IS_LITE } from '@/lib/edition';
import { tooltips } from '@/lib/tooltips';
import { pageCanCall } from '@/lib/voice/desktopCall';
import { useMcpStore } from '@/stores/mcpStore';
import { AASC_CALL_TARGET, useVoiceCallStore } from '@/stores/voiceCallStore';
import { codexVoiceSessionTitle, useAgentVoiceStore } from '@/stores/agentVoiceStore';
import { useSessionStore } from '@/stores/sessionStore';
import styles from '@/styles/modules/Header.module.css';

export default function CallAascButton() {
  const available = useMcpStore((s) => s.available === true);
  const active = useVoiceCallStore((s) => (s.phase === 'starting' || s.phase === 'live') && s.target?.sessionId === null);
  const codexOn = useAgentVoiceStore((s) => s.codexOn);
  const blockedBy = useSessionStore((st) => (active ? null : codexVoiceSessionTitle(codexOn, st.sessions)));
  if (IS_LITE || !available || !pageCanCall()) return null;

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
