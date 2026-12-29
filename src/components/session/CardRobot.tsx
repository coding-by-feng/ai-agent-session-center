/**
 * CardRobot — the AASC robot jumping out of a session's card when the session needs you or finishes (Dec 29 2026, Loud
 * and Urgent by default; rules in lib/cardEffect.ts). In its agent's colour, it waves for ROBOT_SHOW_MS and a click opens
 * the session; hovering or focusing it holds it. Its place is measured from the card on screen (`data-session-card`) and
 * the list that draws it (`data-session-list`); with the card folded away or scrolled out it waits at the bottom of the
 * list, with the session's name. On a page with no session list it stays away: the bell is there for that.
 *
 * Portaled to <body> as `position: fixed`, so no list clips it. Shared by the desktop list and the phone's.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useSessionStore } from '@/stores/sessionStore';
import { alertKind } from '@/lib/alertNotify';
import { detectAgentKind } from '@/lib/cliDetect';
import { robotSpot, ROBOT_HEIGHT, ROBOT_SHOW_MS, ROBOT_WIDTH, type Box, type CardRobotState } from '@/lib/cardEffect';
import { completionStillApplies } from '@/lib/sessionAttention';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import type { AgentKind } from '@/lib/agentKinds';
import type { Session } from '@/types';
import styles from '@/styles/modules/CardRobot.module.css';

const FOLLOW_MS = 150;

const AGENT_COLOR: Record<AgentKind, string> = {
  claude: '#1fc8ee', codex: '#27cf94', opencode: '#b79bff', antigravity: '#ff8fab',
};

const shows = (r: DOMRect) => r.width > 0 && r.height > 0;

/** The list on screen: the open panel's own over the LIVE board under it; none while a call covers them. */
function listOnScreen(): HTMLElement | null {
  const lists = [...document.querySelectorAll<HTMLElement>('[data-session-list]')]
    .filter((el) => !el.closest('[inert]') && shows(el.getBoundingClientRect()));
  return lists.find((el) => el.dataset.sessionList !== 'board') ?? lists[0] ?? null;
}

/** The session's card nearest the top that shows in the list, else any of its cards. */
function cardIn(list: HTMLElement, sessionId: string, seen: Box): Box | null {
  const boxes = [...list.querySelectorAll<HTMLElement>(`[data-session-card="${CSS.escape(sessionId)}"]`)]
    .map((el) => el.getBoundingClientRect()).filter(shows);
  return boxes.find((b) => (b.top + b.bottom) / 2 > seen.top && (b.top + b.bottom) / 2 < seen.bottom) ?? boxes[0] ?? null;
}

function RobotArt() {
  return (
    <svg className={styles.art} width={ROBOT_WIDTH} height={ROBOT_HEIGHT} viewBox="0 0 56 60" aria-hidden="true" focusable="false">
      <g className={styles.arm}>
        <rect x="42" y="22" width="6" height="16" rx="3" fill="var(--bot)" />
        <circle cx="45" cy="21" r="4" fill="var(--bot-trim)" />
      </g>
      <rect x="8" y="38" width="6" height="14" rx="3" fill="var(--bot)" />
      <rect x="15" y="36" width="26" height="18" rx="7" fill="var(--bot)" />
      <rect x="23" y="42" width="10" height="6" rx="3" fill="var(--bot-face)" opacity=".55" />
      <path d="M28 9V5" stroke="var(--bot)" strokeWidth="2" />
      <circle cx="28" cy="4" r="3" fill="var(--bot-trim)" />
      <rect x="6" y="17" width="6" height="11" rx="3" fill="var(--bot-trim)" />
      <rect x="44" y="17" width="6" height="11" rx="3" fill="var(--bot-trim)" />
      <rect x="9" y="8" width="38" height="29" rx="11" fill="var(--bot)" />
      <rect x="14" y="13" width="28" height="19" rx="7" fill="var(--bot-face)" />
      <rect x="20" y="17" width="4" height="7" rx="2" fill="#fff" />
      <rect x="32" y="17" width="4" height="7" rx="2" fill="#fff" />
      <path d="M24 27q4 3 8 0" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export default function CardRobot({ onOpen }: { onOpen: (sessionId: string) => void }) {
  const robot = useCardEffectStore((s) => s.robot);
  const session = useSessionStore((s) => (robot ? s.sessions.get(robot.sessionId) : undefined));
  // Answered, back at work, or gone. A finish stands while the session rests: Urgent reminds of it after it went idle.
  const over = !robot || !session
    || (robot.tone === 'finished' ? !completionStillApplies(session.status) : alertKind(session) === null);
  useEffect(() => {
    if (robot && over) useCardEffectStore.getState().dismissRobot();
  }, [robot, over]);
  if (!robot || !session || over) return null;
  return <Robot key={robot.sessionId} robot={robot} session={session} onOpen={onOpen} />;
}

function Robot({ robot, session, onOpen }: { robot: CardRobotState; session: Session; onOpen: (sessionId: string) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (held) return;
    const t = setTimeout(() => useCardEffectStore.getState().dismissRobot(), ROBOT_SHOW_MS);
    return () => clearTimeout(t);
  }, [held, robot.shownAt]);

  // Follows its card: the list scrolls and reorders under it. Written to its own style, so placing it never re-renders.
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current;
      if (!el) return;
      const list = listOnScreen();
      el.style.visibility = list ? 'visible' : 'hidden';
      if (!list) return;
      const seen = list.getBoundingClientRect();
      const spot = robotSpot(cardIn(list, robot.sessionId, seen), seen, { width: window.innerWidth, height: window.innerHeight });
      el.style.left = `${spot.left}px`;
      el.style.top = `${spot.top}px`;
      el.dataset.onCard = String(spot.onCard);
    };
    place();
    const t = setInterval(place, FOLLOW_MS);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      clearInterval(t);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [robot.sessionId]);

  const title = sessionDisplayTitle(session);
  const what = robot.tone === 'needs' ? 'needs you' : 'finished';
  const more = robot.more > 0 ? `, and ${robot.more} more` : '';
  return createPortal(
    <button
      ref={ref}
      type="button"
      className={styles.robot}
      style={{ '--bot': AGENT_COLOR[detectAgentKind(session) ?? 'claude'] } as CSSProperties}
      data-tone={robot.tone}
      data-testid="card-robot"
      aria-label={`${title} ${what}${more}. Open it`}
      title={`${title} ${what}`}
      onClick={() => {
        useCardEffectStore.getState().dismissRobot();
        onOpen(session.sessionId);
      }}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span className={styles.name} aria-hidden="true">{title}</span>
      <RobotArt />
      {robot.more > 0 && <span className={styles.more} aria-hidden="true">+{robot.more} more</span>}
    </button>,
    document.body,
  );
}
