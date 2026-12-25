/**
 * QuietChips — a group's quiet sessions as one wrapping row of chips at its end (Dec 25 2026), as the desktop rail's
 * Chips mode: idle, or finished and seen, with nothing queued or running (lib/centralChips.ts decides).
 *
 *   (C Fix login 2h) (X ★ Docs 1d) (C Release notes 3d)
 *
 * A tap opens the session; a hold is the row's own menu.
 */
import type { Session } from '@/types';
import { ContextMenu } from '../kit';
import type { ContextMenuItem } from '../kit';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import { agentLabel } from '@/lib/agentKinds';
import { detectAgentKind } from '@/lib/cliDetect';
import { centralGlyph } from '@/lib/centralChoice';
import { displayStatus } from '@/lib/sessionStatusStyle';
import { formatAge } from '@/lib/chat/sessionsModel';
import { phoneStatus } from '@/lib/chat/phoneStatus';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { useCentralSessionsShown } from '@/stores/centralFeatureStore';
import styles from '@/styles/modules/mobile/QuietChips.module.css';

interface QuietChipsProps {
  sessions: readonly Session[];
  now: number;
  onOpen: (session: Session) => void;
  menuFor: (session: Session) => ContextMenuItem[];
}

export default function QuietChips({ sessions, now, onOpen, menuFor }: QuietChipsProps) {
  const showCentral = useCentralSessionsShown();
  return (
    <li className={styles.item}>
      <ul className={styles.chips} aria-label="Quiet sessions">
        {sessions.map((s) => {
          const title = sessionDisplayTitle(s);
          const cli = detectAgentKind(s);
          const mark = launcherForKind(cli);
          const age = formatAge(now - (s.lastActivityAt ?? 0));
          const central = showCentral ? s.central : undefined;
          const spoken = [
            title, central ? 'central session' : null, cli === 'claude' ? 'Claude Code' : cli ? agentLabel(cli) : null,
            phoneStatus(displayStatus(s)).label, s.projectName !== title ? s.projectName : null, age === 'now' ? 'active now' : `${age} ago`,
          ].filter(Boolean).join(', ');
          return (
            <li key={s.sessionId} className={styles.slot}>
              <ContextMenu items={menuFor(s)} label={`Actions for ${title}`}>
                <button type="button" className={styles.chip} onClick={() => onOpen(s)} aria-label={spoken} data-testid={`session-chip-${s.sessionId}`}>
                  {mark && <span className={styles.cli} data-cli={cli} aria-hidden="true"><mark.Icon size={12} /></span>}
                  {central && <span className={styles.central} aria-hidden="true">{centralGlyph(central.kind)}</span>}
                  <span className={styles.name}>{title}</span>
                  <span className={styles.age}>{age}</span>
                </button>
              </ContextMenu>
            </li>
          );
        })}
      </ul>
    </li>
  );
}
