/**
 * AgentsTab — the AGENTS detail tab: a live diagram of the agents working for
 * this session (in-process subagents and agent-team teammates) and a log of
 * what each one did, newest first. Read-only. A subagent card opens that
 * agent's own messages in place of the diagram (SubagentDetail); a teammate
 * card switches to the teammate's session (`onOpenTeammate`: the phone's Agents
 * tab opens its screen instead of selecting it).
 *
 * ✦ Explain (Dec 3 2026): an opened log row, a subagent card and a subagent's
 * detail each offer a popup that says in plain words what that step or
 * subagent is doing or did (ExplainPopover, lazy). `explainable` is false on
 * the phone, whose route allow-list has no explain route.
 *
 * All shaping lives in `lib/agentFlow.ts`; this file only lays it out. The
 * connectors are CSS: a spine from the leader, a bus per row of cards and a
 * stub into each card, dashed lines that flow while that agent is working
 * (still under prefers-reduced-motion).
 */
import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSessionStore } from '@/stores/sessionStore';
import { formatDuration } from '@/lib/format';
import {
  buildAgentFlow, teammatesOf, ancestorsOf, familyOf, subagentNode, subagentLog, explainTargetOf,
  AGENT_STATE_GLYPH, AGENT_STATE_LABEL,
  type AgentNode, type AgentState, type FlowLogRow,
} from '@/lib/agentFlow';
import { explainKey, type ExplainSubject } from '@/lib/stepExplain';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import type { Session } from '@/types';
import Button from '@/components/ui/Button';
import Tooltip from '@/components/ui/Tooltip';
import SessionPromptPeek from './SessionPromptPeek';
import { PEEK_HOVER_DELAY_MS } from '@/lib/promptPeek';
import CopyTextButton from './CopyTextButton';
import SubagentDetail from './SubagentDetail';
import styles from '@/styles/modules/AgentsTab.module.css';

const ExplainPopover = lazy(() => import('./ExplainPopover'));

const STATE_CLASS: Record<AgentState, string | undefined> = {
  working: styles.stateWorking,
  attention: styles.stateAttention,
  idle: styles.stateIdle,
  done: styles.stateDone,
  ended: styles.stateEnded,
};

const KIND_CLASS = {
  leader: styles.kindLeader,
  subagent: styles.kindSubagent,
  teammate: styles.kindTeammate,
  opener: styles.kindOpener,
  opened: styles.kindOpened,
} as const;

const NO_TEAMMATES: Session[] = [];
const NO_FAMILY: (Session | string | number)[] = ['', 0];
/** A card that is another session switches to it; a subagent's opens its messages. */
const CARD_TITLE: Record<AgentNode['kind'], string> = {
  leader: '',
  subagent: 'Open this agent’s messages',
  teammate: 'Open this teammate’s session',
  opener: 'Open the session that opened this one',
  opened: 'Open this session',
};
const isSessionKind = (kind: AgentNode['kind']) => kind === 'teammate' || kind === 'opener' || kind === 'opened';

const TIME_FORMAT: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false };

/** Elapsed-time clock: every second while something runs, every 15 s otherwise. */
const TICK_ACTIVE_MS = 1000;
const TICK_IDLE_MS = 15_000;

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), active ? TICK_ACTIVE_MS : TICK_IDLE_MS);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

interface FamilyTreeProps {
  nodes: AgentNode[];
  parentId: string;
  now: number;
  onOpen: (node: AgentNode) => void;
  cardRef: (id: string) => (el: HTMLButtonElement | null) => void;
  label?: string;
}

/** The sessions under one card, as nested lists so each level's line runs past the subtrees between its cards. */
function FamilyTree({ nodes, parentId, now, onOpen, cardRef, label }: FamilyTreeProps) {
  const kids = nodes.filter((n) => n.parentId === parentId);
  if (kids.length === 0) return null;
  return (
    <ul className={styles.familyTree} aria-label={label}>
      {kids.map((node) => (
        <li
          className={styles.familyItem}
          data-depth={Math.min(node.depth ?? 1, 3)}
          data-active={node.state === 'working'}
          data-finished={node.state === 'done' || node.state === 'ended'}
          key={node.id}
        >
          <AgentCard node={node} now={now} onOpen={onOpen} buttonRef={cardRef(node.id)} />
          {(node.hiddenBelow ?? 0) > 0 && (
            <button type="button" className={styles.moreBelow} onClick={() => onOpen(node)}>
              +{plural(node.hiddenBelow ?? 0, 'more session')} below {node.name} ›
            </button>
          )}
          <FamilyTree nodes={nodes} parentId={node.id} now={now} onOpen={onOpen} cardRef={cardRef} />
        </li>
      ))}
    </ul>
  );
}

interface AgentCardProps {
  node: AgentNode;
  now: number;
  /** Makes the card a button (subagents and teammates; the leader is the session itself). */
  onOpen?: (node: AgentNode) => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
  /** Keeps the bottom-right corner free for the ✦ Explain button drawn over it. */
  explainRoom?: boolean;
}

function AgentCard({ node, now, onOpen, buttonRef, explainRoom }: AgentCardProps) {
  // Every diagram card is a session (Dec 23 2026): resting on it shows the rail's prompt peek (Dec 24 2026).
  const session = useSessionStore((s) => s.sessions.get(node.id));
  // Always the same wrapper (disabled without a session), so the card's button isn't remounted, and focus kept,
  // when its session enters or leaves the store.
  return (
    <Tooltip
      label={node.name}
      content={session ? <SessionPromptPeek session={session} /> : undefined}
      disabled={!session}
      wide
      interactive
      delay={PEEK_HOVER_DELAY_MS}
      placement="right"
      triggerClassName={styles.peekTrigger}
    >
      <AgentCardBody node={node} now={now} onOpen={onOpen} buttonRef={buttonRef} explainRoom={explainRoom} peek={!!session} />
    </Tooltip>
  );
}

function AgentCardBody({ node, now, onOpen, buttonRef, explainRoom, peek }: AgentCardProps & { peek: boolean }) {
  const elapsed = formatDuration((node.endedAt ?? now) - node.startedAt);
  const label = `${node.name}, ${node.kind}, ${AGENT_STATE_LABEL[node.state]}`;
  // Spans only: the same content sits inside a <button> for an openable card.
  const content = (
    <>
      <span className={styles.cardHead}>
        {/* With the peek open on hover, native titles would be a second tooltip on top of it. */}
        <span className={styles.cardName} title={peek ? undefined : node.name}>{node.name}</span>
        <span className={`${styles.state} ${STATE_CLASS[node.state] ?? ''}`}>
          <span aria-hidden="true">{AGENT_STATE_GLYPH[node.state]}</span> {AGENT_STATE_LABEL[node.state]}
        </span>
      </span>
      <span className={styles.cardRole}>
        {node.role}{elapsed ? ` · ${elapsed}` : ''}
      </span>
      {node.tool && (
        <span className={styles.cardTool}>
          <span className={styles.toolName}>{node.tool}</span>
          {node.target && <span className={styles.toolTarget} title={peek ? undefined : node.target}>{node.target}</span>}
        </span>
      )}
      {node.description && <span className={styles.cardDesc} title={peek ? undefined : node.description}>{node.description}</span>}
      <span className={`${styles.cardMeta}${explainRoom ? ` ${styles.cardMetaRoom}` : ''}`}>{plural(node.toolCount, 'tool')}</span>
    </>
  );
  if (!onOpen) {
    return <article className={`${styles.card} ${KIND_CLASS[node.kind]}`} aria-label={label}>{content}</article>;
  }
  return (
    <button
      type="button"
      ref={buttonRef}
      className={`${styles.card} ${styles.cardButton} ${KIND_CLASS[node.kind]}`}
      aria-label={label}
      // The peek names the session; a native title on top of it would be a second tooltip.
      title={peek ? undefined : CARD_TITLE[node.kind]}
      onClick={() => onOpen(node)}
    >
      {content}
      <span className={styles.cardOpen} aria-hidden="true">›</span>
    </button>
  );
}

/** The detail row names the call's time in full: the cell shows only HH:MM:SS. */
const FULL_TIME_FORMAT: Intl.DateTimeFormatOptions = {
  weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
};

/** The server ends a `detail` it had to cut with this (`toolInputDetail` in server/sessionTrim.ts). */
const CUT_MARK = '…';

/** ✦ Explain was asked for a row (or a card): the button is where the popup goes. */
type ExplainRow = (row: FlowLogRow, anchor: HTMLElement) => void;

function LogDetail({ row, onExplain }: { row: FlowLogRow; onExplain?: ExplainRow }) {
  // `detail` is the fuller text the server kept for the newest calls; agents'
  // start/finish rows show the target itself.
  const shown = row.detail ?? row.target;
  const cut = row.detail !== undefined && row.detail.endsWith(CUT_MARK);
  // The marker is for the eye; what is copied is the command.
  const text = cut ? shown.slice(0, -CUT_MARK.length) : shown;
  return (
    <div className={styles.logDetail}>
      <div className={styles.logDetailHead}>
        <span className={styles.logDetailMeta}>
          {row.action} · {row.agent} · {new Date(row.at).toLocaleString([], FULL_TIME_FORMAT)}
        </span>
        <span className={styles.logDetailActions}>
          {onExplain && explainTargetOf(row) && (
            <Button size="sm" icon="✦" onClick={(e) => onExplain(row, e.currentTarget)}>Explain</Button>
          )}
          <CopyTextButton text={text} />
        </span>
      </div>
      <pre className={styles.logDetailText}>{shown}</pre>
      {cut && <p className={styles.logDetailNote}>Showing the first {text.length.toLocaleString('en-US')} characters.</p>}
      {row.failed && <p className={styles.logDetailError}>✗ failed{row.error ? ` — ${row.error}` : ''}</p>}
    </div>
  );
}

function LogTable({ rows, onExplain, onOpenAgent, agentRef }: {
  rows: FlowLogRow[];
  onExplain?: ExplainRow;
  onOpenAgent?: (agentId: string) => void;
  /** Focus comes back to the name a subagent was opened from. */
  agentRef?: (agentId: string) => (el: HTMLButtonElement | null) => void;
}) {
  const idBase = useId();
  // Opened rows by key. Rows are keyed by the call, not by their place in the
  // capped tool log (agentFlow.toolKeys), so a row stays open as the log rolls.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  // A drag-select ends in a click on the row; it must not fold away what the
  // user is selecting. Only a selection INSIDE this row counts: one left in an
  // opened detail must not make every other row ignore its clicks, and a click a
  // keyboard sends (Enter or Space on the button: `detail` 0) never does.
  const onRowClick = (e: MouseEvent<HTMLTableRowElement>, key: string) => {
    const selection = window.getSelection();
    const selectedHere = !!selection && !selection.isCollapsed && !!selection.anchorNode
      && e.currentTarget.contains(selection.anchorNode);
    if (e.detail !== 0 && selectedHere) return;
    toggle(key);
  };
  if (rows.length === 0) return null;
  return (
    <table className={styles.log} aria-label="Agent activity">
      <thead>
        <tr><th scope="col">Time</th><th scope="col">Agent</th><th scope="col">Action</th><th scope="col">Target</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const openable = r.target !== '';
          const isOpen = openable && open.has(r.key);
          const detailId = `${idBase}-${r.key.replace(/\s/g, '_')}`;
          const classes = [r.failed && styles.logFailed, openable && styles.logOpenable, isOpen && styles.logOpen]
            .filter(Boolean).join(' ');
          return (
            <Fragment key={r.key}>
              {/* One click handler, on the row: the button inside is the keyboard and
                  screen-reader way in, and its click bubbles here exactly once. */}
              <tr className={classes || undefined} onClick={openable ? (e) => onRowClick(e, r.key) : undefined}>
                <td className={styles.logTime}>{new Date(r.at).toLocaleTimeString([], TIME_FORMAT)}</td>
                <td className={`${styles.logAgent} ${KIND_CLASS[r.kind]}`} title={r.agent}>
                  {/* A subagent has no card on the diagram (sessions only): its name opens its messages. */}
                  {onOpenAgent && r.kind === 'subagent' && r.agentId ? (
                    <button
                      type="button"
                      ref={agentRef?.(r.agentId)}
                      className={styles.logAgentOpen}
                      aria-label={`Open ${r.agent}'s messages`}
                      onClick={(e) => { e.stopPropagation(); onOpenAgent(r.agentId!); }}
                    >
                      {r.agent}
                    </button>
                  ) : r.agent}
                </td>
                {/* The failure mark leads the cell: a trailing "(failed)" was cut off
                    at narrow widths, leaving colour alone to say it. */}
                <td className={styles.logAction}>
                  {r.failed && <span className={styles.failMark} aria-label="failed" title="failed">✗ </span>}
                  {r.action}
                </td>
                <td className={styles.logTarget} title={r.target}>
                  {openable ? (
                    <button type="button" className={styles.logToggle} aria-expanded={isOpen} aria-controls={isOpen ? detailId : undefined}>
                      <span className={styles.chevron} aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                      <span className={styles.logTargetText}>{r.target}</span>
                    </button>
                  ) : r.target}
                </td>
              </tr>
              {isOpen && (
                <tr id={detailId} className={styles.logDetailRow}>
                  <td colSpan={4} className={styles.logDetailCell}><LogDetail row={r} onExplain={onExplain} /></td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

export interface AgentsTabProps {
  sessionId: string;
  /** A teammate card was opened. Default: select that session (the desktop panel follows). */
  onOpenTeammate?: (sessionId: string) => void;
  /** While a subagent is open, hand its close to the host's Back (the phone's back layers); returns the undo. */
  backLayer?: (close: () => void) => () => void;
  /** ✦ Explain on rows and subagents. False on the phone (its route allow-list has no explain route). */
  explainable?: boolean;
}

/** The time a step happened, as its row shows it. */
const stepTime = (at: number) => new Date(at).toLocaleTimeString([], TIME_FORMAT);

export default function AgentsTab({ sessionId, onOpenTeammate, backLayer, explainable = true }: AgentsTabProps) {
  const leader = useSessionStore((s) => s.sessions.get(sessionId));
  // Shallow-compared, so another session's update doesn't rebuild the flow.
  const teammates = useSessionStore(useShallow((s) => {
    const self = s.sessions.get(sessionId);
    return self ? teammatesOf(self, s.sessions) : NO_TEAMMATES;
  }));
  // Its family (Session.openedBy, sessionFamily.ts): every session above it and every one below, A → B → C.
  const ancestors = useSessionStore(useShallow((s) => {
    const self = s.sessions.get(sessionId);
    return self ? ancestorsOf(self, s.sessions) : NO_TEAMMATES;
  }));
  const family = useSessionStore(useShallow((s) => {
    const self = s.sessions.get(sessionId);
    if (!self) return NO_FAMILY;
    const { descendants, hidden } = familyOf(self, s.sessions);
    // Flat for the shallow compare: the sessions, then their places in the tree.
    return [...descendants.map((d) => d.session), descendants.map((d) => `${d.depth}:${d.hiddenBelow ?? 0}:${d.parentId}`).join('|'), hidden];
  }));
  const flow = useMemo(() => {
    if (!leader) return null;
    const hidden = family[family.length - 1] as number;
    const places = (family[family.length - 2] as string | undefined)?.split('|') ?? [];
    const descendants = (family.slice(0, -2) as Session[]).map((session, i) => {
      const [depth, hiddenBelow, ...rest] = places[i].split(':');
      return { session, depth: Number(depth), hiddenBelow: Number(hiddenBelow), parentId: rest.join(':') };
    });
    return buildAgentFlow(leader, teammates, { ancestors, descendants, hiddenDescendants: hidden });
  }, [leader, teammates, ancestors, family]);
  const running = !!flow && (flow.live > 0 || flow.leader.state === 'working');
  const now = useNow(running);

  // The subagent whose messages are open, for the session it was opened in:
  // showing another session closes it without an effect.
  const [opened, setOpened] = useState<{ sessionId: string; agentId: string } | null>(null);
  const openId = opened?.sessionId === sessionId ? opened.agentId : null;
  const openNode = useMemo(() => (leader && openId ? subagentNode(leader, openId) : null), [leader, openId]);
  const openRun = openId ? leader?.subagents?.find((r) => r.agentId === openId) : undefined;
  // Every call and the finish change the run: the detail refetches on that.
  const openVersion = openRun ? `${openRun.status}:${openRun.toolCount}:${openRun.lastActivityAt}:${openRun.endedAt ?? ''}` : '';
  const fallbackRows = useMemo(() => (leader && openId ? subagentLog(leader, openId) : []), [leader, openId]);
  // Back puts focus on the card the detail was opened from. Only in that commit:
  // a card no longer drawn must not take focus when it reappears later.
  const returnFocusTo = useRef<string | null>(null);
  useEffect(() => { returnFocusTo.current = null; }, [openId]);

  const openCard = useCallback((node: AgentNode) => {
    if (isSessionKind(node.kind)) {
      if (onOpenTeammate) onOpenTeammate(node.id);
      else useSessionStore.getState().selectSession(node.id);
    } else if (node.kind === 'subagent') setOpened({ sessionId, agentId: node.id });
  }, [sessionId, onOpenTeammate]);
  const openSubagent = useCallback((agentId: string) => setOpened({ sessionId, agentId }), [sessionId]);
  const closeDetail = useCallback(() => {
    returnFocusTo.current = openId;
    setOpened(null);
  }, [openId]);
  const detailOpen = !!openNode;
  useEffect(() => (detailOpen && backLayer ? backLayer(closeDetail) : undefined), [detailOpen, backLayer, closeDetail]);
  const cardRef = (id: string) => (el: HTMLButtonElement | null) => {
    if (el && returnFocusTo.current === id) {
      returnFocusTo.current = null;
      el.focus();
    }
  };

  // ✦ Explain: what is being explained, kept as it was when clicked (a new click is a new question), and
  // the button it was asked from. Showing another session closes it.
  const [explaining, setExplaining] = useState<{ subject: ExplainSubject; anchor: HTMLElement } | null>(null);
  // Dropped, not just hidden: coming back, its button would be gone (the log remounts per session).
  const [explainSession, setExplainSession] = useState(sessionId);
  if (explainSession !== sessionId) {
    setExplainSession(sessionId);
    setExplaining(null);
  }
  const shownExplain = explaining?.subject.sessionId === sessionId ? explaining : null;
  const closeExplain = useCallback(() => setExplaining(null), []);
  const toggleExplain = useCallback((subject: ExplainSubject, anchor: HTMLElement) => {
    setExplaining((cur) => (cur?.anchor === anchor ? null : { subject, anchor }));
  }, []);
  const subagentSubject = useCallback((agentId: string): ExplainSubject | null => {
    const run = leader?.subagents?.find((r) => r.agentId === agentId);
    if (!leader || !run) return null;
    return {
      sessionId, projectName: leader.projectName ?? '', sessionTitle: sessionDisplayTitle(leader),
      // A subagent that has moved on since it was explained is asked about again.
      target: { kind: 'subagent', agentId, version: `${run.status}:${run.toolCount}` },
      title: `${run.agentType} subagent`,
      text: run.description ?? '',
    };
  }, [leader, sessionId]);
  const explainRow = useCallback((row: FlowLogRow, anchor: HTMLElement) => {
    const target = explainTargetOf(row);
    if (!leader || !target) return;
    if (target.kind === 'subagent') {
      const subject = subagentSubject(target.agentId);
      if (subject) toggleExplain(subject, anchor);
      return;
    }
    const detail = row.detail?.endsWith(CUT_MARK) ? row.detail.slice(0, -CUT_MARK.length) : row.detail;
    toggleExplain({
      sessionId, projectName: leader.projectName ?? '', sessionTitle: sessionDisplayTitle(leader),
      target, title: `${row.action} · ${row.agent} · ${stepTime(row.at)}`, text: detail ?? row.target,
    }, anchor);
  }, [leader, sessionId, subagentSubject, toggleExplain]);
  const explainAgent = useCallback((agentId: string, anchor: HTMLElement) => {
    const subject = subagentSubject(agentId);
    if (subject) toggleExplain(subject, anchor);
  }, [subagentSubject, toggleExplain]);
  const onExplainRow = explainable ? explainRow : undefined;
  const popover = shownExplain && (
    <Suspense fallback={null}>
      <ExplainPopover
        key={explainKey(shownExplain.subject.sessionId, shownExplain.subject.target, 'simple')}
        subject={shownExplain.subject}
        anchor={shownExplain.anchor}
        onClose={closeExplain}
      />
    </Suspense>
  );

  if (!flow) return null;

  if (openNode) {
    return (
      <div className={styles.root}>
        <SubagentDetail
          key={`${sessionId}:${openNode.id}`}
          sessionId={sessionId}
          node={openNode}
          version={openVersion}
          now={now}
          onBack={closeDetail}
          onExplain={explainable ? (anchor) => explainAgent(openNode.id, anchor) : undefined}
          fallback={fallbackRows.length > 0 ? <LogTable rows={fallbackRows} onExplain={onExplainRow} /> : null}
        />
        {popover}
      </div>
    );
  }

  const hasFamily = flow.ancestors.length > 0 || flow.agents.length > 0 || flow.popups > 0 || flow.hiddenFinished > 0;

  return (
    <div className={styles.root}>
      <div className={styles.legend}>
        {flow.ancestors.length > 0 && <span className={`${styles.legendItem} ${styles.kindOpener}`}><span className={styles.swatch} aria-hidden="true" />created it</span>}
        <span className={`${styles.legendItem} ${styles.kindLeader}`}><span className={styles.swatch} aria-hidden="true" />this session</span>
        <span className={`${styles.legendItem} ${styles.kindOpened}`}><span className={styles.swatch} aria-hidden="true" />created by it</span>
        <span className={`${styles.legendItem} ${styles.kindTeammate}`}><span className={styles.swatch} aria-hidden="true" />teammate</span>
        <span className={`${styles.legendItem} ${styles.kindSubagent}`}><span className={styles.swatch} aria-hidden="true" />subagent (log)</span>
        <span className={styles.counts}>
          {flow.live} working{flow.waiting > 0 ? ` · ${flow.waiting} waiting on you` : ''} · {flow.finished} finished
        </span>
      </div>

      {/* Sessions only (Dec 23 2026): who created this session, up to the root, then what it created, and theirs. */}
      <section className={styles.diagram} aria-label="Session family">
        {flow.ancestors.map((node) => (
          <div className={styles.familyUp} key={node.id}>
            <AgentCard node={node} now={now} onOpen={openCard} buttonRef={cardRef(node.id)} />
          </div>
        ))}
        <AgentCard node={flow.leader} now={now} />
        {flow.agents.length > 0 && (
          <FamilyTree
            nodes={flow.agents}
            parentId={flow.leader.id}
            now={now}
            onOpen={openCard}
            cardRef={cardRef}
            label="Sessions it created"
          />
        )}
        {flow.popups > 0 && (
          <p className={styles.note}>+{plural(flow.popups, 'AI popup')} opened from it (see AI POPUPS).</p>
        )}
        {flow.hiddenDescendants - flow.agents.reduce((n, a) => n + (a.hiddenBelow ?? 0), 0) > 0 && (
          <p className={styles.note}>
            {plural(flow.hiddenDescendants - flow.agents.reduce((n, a) => n + (a.hiddenBelow ?? 0), 0), 'more session')} not shown.
          </p>
        )}
        {!hasFamily && (
          <p className={styles.note}>No sessions created by this one yet. Sessions it opens, forks and teammates appear here.</p>
        )}
        {!flow.reportsSubagents && (
          <p className={styles.note}>Codex doesn’t report subagents to AASC, so the log shows this session’s own steps only.</p>
        )}
      </section>

      {/* Keyed by session: opened rows belong to the session they were opened in. */}
      <LogTable key={sessionId} rows={flow.log} onExplain={onExplainRow} onOpenAgent={openSubagent} agentRef={cardRef} />
      {popover}
    </div>
  );
}
