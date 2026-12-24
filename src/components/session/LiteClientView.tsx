import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { LITE_CLIENT_TABS } from '@/lib/edition';
import { sortByRecentWork, RECENT_TICK_MS } from '@/lib/recentSessions';
import { pickActiveNow } from '@/lib/activeNow';
import { ancestorsOf, roomsInTreeOrder } from '@/lib/roomTree';
import { isRoomWriter, requestRoomChange } from '@/lib/roomSync';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { isListedSession } from '@/lib/sessionSort';
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useWsStore } from '@/stores/wsStore';
import type { RoomOp } from '@/types/room';
import type { Session } from '@/types/session';
import Button from '@/components/ui/Button';
import IconButton from '@/components/ui/IconButton';
import NativeSelect from '@/components/ui/NativeSelect';
import TextInput from '@/components/ui/TextInput';
import Tabs from '@/components/ui/Tabs';
import { PinIcon, SkullIcon } from '@/components/ui/icons';
import { showToast } from '@/components/ui/ToastContainer';
import { TerminalContent } from './DetailPanel';
import KillConfirmModal from './KillConfirmModal';
import styles from '@/styles/modules/LiteClient.module.css';

const Project = lazy(() => import('./ProjectTabContainer'));
const lastSessionKey = 'lite-client-last-session';

async function changeRoom(op: RoomOp) {
  const outcome = await requestRoomChange(op, isRoomWriter());
  if (!outcome.ok) showToast(outcome.message, 'error');
}

function SessionRow({ session, active }: { session: Session; active: boolean }) {
  const id = session.sessionId;
  const name = sessionDisplayTitle(session);
  const pin = session.pinned ? 'Unpin session' : 'Pin session';
  return (
    <div className={styles.row} data-active={active}>
      <button className={styles.pick} title={name} aria-current={active}
        onClick={() => useSessionStore.getState().selectSession(id)}>
        <span>{name}</span>
      </button>
      <IconButton label={pin} ariaLabel={pin + ' ' + name} pressed={!!session.pinned}
        onClick={() => useSessionStore.getState().togglePin(id)}>
        <PinIcon filled={!!session.pinned} />
      </IconButton>
      <span className={styles.danger}>
        <IconButton label="Kill session" ariaLabel={'Kill session ' + name} tone="danger"
          onClick={() => useUiStore.getState().openSessionKill(id)}><SkullIcon /></IconButton>
      </span>
    </div>
  );
}

export default function LiteClientView() {
  const sessions = useSessionStore(s => s.sessions);
  const selected = useSessionStore(s => s.selectedSessionId);
  const ready = useWsStore(s => s.snapshotReceived);
  const connected = useWsStore(s => s.connected);
  const rooms = useRoomStore(s => s.rooms);
  const [creating, setCreating] = useState<{ parentId?: string } | null>(null);
  const [tab, setTab] = useState('terminal');
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const [previous] = useState(() => localStorage.getItem(lastSessionKey));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), RECENT_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  const ordered = useMemo(() => sortByRecentWork([...sessions.values()].filter(isListedSession), now), [sessions, now]);
  const current = ordered.find(s => s.sessionId === selected)
    ?? ordered.find(s => s.sessionId === previous) ?? ordered[0];
  const id = current?.sessionId;

  useEffect(() => {
    // New, Fork and Clone may select a PTY before its first WebSocket update.
    if (!ready || !id || (selected && !sessions.has(selected))) return;
    if (selected !== id) useSessionStore.getState().selectSession(id);
    localStorage.setItem(lastSessionKey, id);
  }, [id, ready, selected, sessions]);

  const tree = roomsInTreeOrder(rooms);
  const room = tree.find(r => id && r.sessionIds.includes(id));
  const assigned = new Set(tree.flatMap(r => r.sessionIds));
  const pinned = ordered.filter(s => s.pinned);
  const recent = pickActiveNow(ordered.filter(s => !s.pinned), now);
  const rest = ordered.filter(s => !s.pinned && !recent.includes(s) && !assigned.has(s.sessionId));
  const rows = (list: Session[]) => list.map(s =>
    <SessionRow key={s.sessionId} session={s} active={s === current} />);
  const content = current && (
    <>
      <div className={styles.pane} hidden={tab !== 'terminal'}>
        <TerminalContent sessionId={current.sessionId} terminalId={current.terminalId}
          source={current.source} status={current.status} projectPath={current.projectPath} />
      </div>
      {tab === 'project' && <Suspense fallback={null}>
        <Project key={current.sessionId} sessionId={current.sessionId} projectPath={current.projectPath} />
      </Suspense>}
    </>
  );

  return (
    <main className={styles.shell}>
      <aside className={styles.rail} aria-label="Sessions">
        <div className={styles.heading}>
          <strong>Sessions</strong>
          <Button variant="primary" disabled={!connected} onClick={() => useUiStore.getState().openNewSession()}>+ New Session</Button>
        </div>
        <div className={styles.list}>
          {pinned.length > 0 && <details open><summary>Pinned</summary>{rows(pinned)}</details>}
          {recent.length > 0 && <details open><summary>Active now</summary>{rows(recent)}</details>}
          <div className={styles.group}>Rooms<IconButton label="New room" onClick={() => setCreating({})}>+</IconButton></div>
          {creating && <form className={styles.compose} onSubmit={e => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
            if (name) {
              void changeRoom({ type: 'create', name, parentId: creating.parentId });
              setCreating(null);
            }
          }}>
            <TextInput autoFocus name="name" required aria-label="Room name"
              placeholder={creating.parentId ? 'Subroom name' : 'Room name'} />
            <Button type="submit">Add</Button>
            <IconButton label="Cancel" onClick={() => setCreating(null)}>×</IconButton>
          </form>}
          {tree.map(r => {
            const parents = ancestorsOf(rooms, r);
            if (parents.some(p => folded.has(p.id))) return null;
            const open = !folded.has(r.id);
            return <section key={r.id} className={parents.length ? styles.child : undefined}>
              <div className={styles.group}>
                <button className={styles.pick} aria-expanded={open} title={r.name} onClick={() => {
                  const next = new Set(folded);
                  if (open) next.add(r.id);
                  else next.delete(r.id);
                  setFolded(next);
                }}><span>{open ? '▾ ' : '▸ '}{r.name}</span></button>
                <IconButton label="New subroom" ariaLabel={'New subroom in ' + r.name} onClick={() => setCreating({ parentId: r.id })}>+</IconButton>
              </div>
              {open && rows(ordered.filter(s => r.sessionIds.includes(s.sessionId)))}
            </section>;
          })}
          {rest.length > 0 && <details open><summary>Other sessions</summary>{rows(rest)}</details>}
        </div>
      </aside>
      <section className={styles.work}>
        {!ready || !connected ? <div className={styles.empty} role="status">Connecting…</div>
          : !current ? <div className={styles.empty}>No active sessions</div>
          : <>
            <div className={styles.heading}>
              <strong title={sessionDisplayTitle(current)}>{sessionDisplayTitle(current)}</strong>
              <span>{current.status}</span>
              <NativeSelect aria-label="Session room" value={room?.id ?? ''}
                onChange={value => void changeRoom({ type: 'move', sessionId: current.sessionId, roomId: value || null })}
                options={[{ value: '', label: 'No room' }, ...tree.map(r => ({
                  value: r.id, label: [...ancestorsOf(rooms, r), r].map(p => p.name).join(' / '),
                }))]} />
            </div>
            <Tabs tabs={LITE_CLIENT_TABS.map(key => ({ id: key, label: key === 'project' ? 'Project' : 'Terminal', content }))}
              activeTab={tab} onTabChange={setTab} containerClassName={styles.tabs} panelClassName={styles.panel}
              tabListClassName={styles.bar} tabClassName={styles.tab} activeTabClassName={styles.active} />
          </>}
      </section>
      <KillConfirmModal />
    </main>
  );
}
