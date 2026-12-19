/**
 * TeamDetail — one team inside the Teams card (Dec 19 2026, plan Part E).
 *
 *   ← Teams   Studio · owner
 *   People      bo@example.com · member          [Make admin] [Remove]
 *               [ email to invite      ] [Invite]
 *   This computer  [✓] Shared with Studio
 *               Whole computer · Operate                  [Remove]
 *               [Whole computer ▾] [See ▾] [No files ▾] ☐ Can start   [Allow]
 *   ▸ Private sessions (2)   never shown to any team
 *   Team computers  Cy’s Mac mini · cy@…                       [Connect]   ← desktop app only
 *               (its granted sessions then show with your other computers')
 *               [Delete team] / [Leave team]   ← apart, below a divider
 *
 * Grants are this computer's (/api/group-grants); nothing is reachable until one names something. Private beats every
 * grant. Removing someone, stopping the share or leaving ends their devices here (the server does it).
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import Button from '@/components/ui/Button';
import NativeSelect from '@/components/ui/NativeSelect';
import TextInput from '@/components/ui/TextInput';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import {
  FILES_LABEL, LEVEL_LABEL, TEAM_LEVELS, TeamsApiError, grantSummary, scopeLabel, teamsApi,
  type TeamDetail as Detail, type TeamFiles, type TeamGrant, type TeamLevel, type TeamScope,
} from '@/lib/teamsApi';
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import styles from '@/styles/modules/CloudResources.module.css';

const errorText = (error: unknown): string => (error instanceof TeamsApiError ? error.message : 'That didn’t work. Try again.');

interface Props {
  teamId: string;
  onBack: () => void;
  onGone: () => void;
}

export default function TeamDetail({ teamId, onBack, onGone }: Props) {
  const [team, setTeam] = useState<Detail | null>(null);
  const [grants, setGrants] = useState<TeamGrant[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState('');
  const [scopeKind, setScopeKind] = useState<'computer' | 'room' | 'project'>('computer');
  const [roomId, setRoomId] = useState('');
  const [path, setPath] = useState('');
  const [level, setLevel] = useState<TeamLevel>('view');
  const [files, setFiles] = useState<TeamFiles>('none');
  const [canStart, setCanStart] = useState(false);
  const [connected, setConnected] = useState<string | null>(null);
  // Only Electron's main process can enroll this computer elsewhere (the device key lives in its store).
  const teamConnect = window.electronAPI?.remotes?.teamConnect;
  const rooms = useRoomStore((s) => s.rooms);
  const sessions = useSessionStore((s) => s.sessions);

  const load = useCallback(() => {
    Promise.all([teamsApi.get(teamId), teamsApi.grants()])
      .then(([t, g]) => { setTeam(t); setGrants(g.filter((x) => x.groupId === teamId)); setError(null); })
      .catch((e: unknown) => setError(errorText(e)));
  }, [teamId]);
  useEffect(load, [load]);

  const act = async (work: () => Promise<unknown>, after: () => void = load) => {
    setBusy(true);
    try {
      await work();
      setError(null);
      after();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const roomName = useCallback((id: string) => rooms.find((r) => r.id === id)?.name ?? null, [rooms]);
  const sessionName = useCallback((id: string) => {
    const s = sessions.get(id);
    return s ? sessionDisplayTitle(s) : null;
  }, [sessions]);
  const live = useMemo(() => [...sessions.values()].filter((s) => s.status !== 'ended'), [sessions]);
  const privateCount = live.filter((s) => s.groupPrivate).length;

  if (!team) {
    return (
      <div>
        <Button size="sm" variant="quiet" onClick={onBack}>← Teams</Button>
        {error ? <div className={styles.error} role="alert">{error}</div> : <p className={styles.hint}>Loading…</p>}
      </div>
    );
  }
  const admin = team.role === 'owner' || team.role === 'admin';
  const me = team.you ?? null;

  const invite = (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim()) return;
    void act(async () => { await teamsApi.invite(team.id, email.trim()); setEmail(''); });
  };
  const scope = (): TeamScope | null => {
    if (scopeKind === 'computer') return { kind: 'computer' };
    if (scopeKind === 'room') return roomId ? { kind: 'room', roomId } : null;
    return path.trim().startsWith('/') ? { kind: 'project', path: path.trim() } : null;
  };
  const allow = (event: FormEvent) => {
    event.preventDefault();
    const s = scope();
    if (!s) return;
    // Starting sessions needs a folder: a room grant can't carry it (memberMayStart reads computer and project only).
    void act(() => teamsApi.putGrant({ groupId: team.id, scope: s, level, files, canStart: canStart && s.kind !== 'room' }));
  };

  return (
    <div className={styles.teamDetail}>
      <div className={styles.toolbar}>
        <Button size="sm" variant="quiet" onClick={onBack}>← Teams</Button>
        <strong>{team.name}</strong>
        <span className={styles.hint}>{team.role}</span>
      </div>
      {error && <div className={styles.error} role="alert">{error}</div>}

      <h4>People</h4>
      <ul className={styles.teamList}>
        {team.members.map((m) => (
          <li key={m.ownerId} className={styles.teamRow}>
            <span className={styles.teamName}>
              {m.email ?? 'A member'}<span className={styles.hint}>{` · ${m.role}`}</span>
            </span>
            {team.role === 'owner' && m.role !== 'owner' && (
              <Button size="sm" disabled={busy} onClick={() => void act(() => teamsApi.setRole(team.id, m.ownerId, m.role === 'admin' ? 'member' : 'admin'))}>
                {m.role === 'admin' ? 'Make member' : 'Make admin'}
              </Button>
            )}
            {admin && m.role !== 'owner' && m.ownerId !== me && (
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void act(() => teamsApi.removeMember(team.id, m.ownerId))}>
                Remove
              </Button>
            )}
          </li>
        ))}
        {team.invites.map((i) => (
          <li key={i.inviteId} className={styles.teamRow}>
            <span className={styles.teamName}>{i.email}<span className={styles.hint}> · invited</span></span>
            {admin && <Button size="sm" disabled={busy} onClick={() => void act(() => teamsApi.withdraw(team.id, i.inviteId))}>Withdraw</Button>}
          </li>
        ))}
      </ul>
      {admin && (
        <form className={styles.toolbar} onSubmit={invite}>
          <TextInput type="email" aria-label="Email to invite" placeholder="Email to invite" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" disabled={busy || !email.trim()}>Invite</Button>
        </form>
      )}

      <h4>This computer</h4>
      <label className={styles.teamToggle}>
        <input type="checkbox" checked={team.sharedHere} disabled={busy} onChange={(e) => void act(() => teamsApi.share(team.id, e.target.checked))} />
        Shared with {team.name}
      </label>
      {team.sharedHere && (
        <>
          {grants.length === 0 && <p className={styles.hint}>The team sees nothing here until you allow something.</p>}
          <ul className={styles.teamList} aria-label="What the team may reach here">
            {grants.map((g) => (
              <li key={JSON.stringify(g.scope)} className={styles.teamRow}>
                <span className={styles.teamName}>
                  {scopeLabel(g.scope, { room: roomName, session: sessionName })}<span className={styles.hint}>{` · ${grantSummary(g)}`}</span>
                </span>
                <Button size="sm" disabled={busy} onClick={() => void act(() => teamsApi.removeGrant(team.id, g.scope))}>Remove</Button>
              </li>
            ))}
          </ul>
          <form className={styles.toolbar} onSubmit={allow}>
            <NativeSelect
              aria-label="What to share"
              value={scopeKind}
              onChange={setScopeKind}
              options={[{ value: 'computer', label: 'Whole computer' }, { value: 'room', label: 'A room' }, { value: 'project', label: 'A project folder' }]}
            />
            {scopeKind === 'room' && (
              <NativeSelect
                aria-label="Room"
                value={roomId}
                onChange={setRoomId}
                options={[{ value: '', label: 'Choose a room' }, ...rooms.map((r) => ({ value: r.id, label: r.name }))]}
              />
            )}
            {scopeKind === 'project' && (
              <TextInput aria-label="Project folder" placeholder="/Users/you/project" value={path} onChange={(e) => setPath(e.target.value)} />
            )}
            <NativeSelect
              aria-label="What they may do"
              value={level}
              onChange={setLevel}
              options={TEAM_LEVELS.map((l) => ({ value: l, label: LEVEL_LABEL[l] }))}
            />
            <NativeSelect
              aria-label="Their project files"
              value={files}
              onChange={setFiles}
              options={(['none', 'read', 'write'] as const).map((f) => ({ value: f, label: FILES_LABEL[f] }))}
            />
            {scopeKind !== 'room' && (
              <label className={styles.teamToggle}>
                <input type="checkbox" checked={canStart} onChange={(e) => setCanStart(e.target.checked)} />
                Can start sessions
              </label>
            )}
            <Button type="submit" disabled={busy || !scope()}>Allow</Button>
          </form>
          <details>
            <summary>{`Private sessions (${privateCount})`}</summary>
            <p className={styles.hint}>A private session is never shown to any team.</p>
            <ul className={styles.teamList}>
              {live.map((s) => (
                <li key={s.sessionId} className={styles.teamRow}>
                  <label className={styles.teamToggle}>
                    <input
                      type="checkbox"
                      checked={!!s.groupPrivate}
                      disabled={busy}
                      onChange={(e) => void act(() => teamsApi.setPrivate(s.sessionId, e.target.checked), () => {})}
                    />
                    {sessionDisplayTitle(s)}
                  </label>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}

      {teamConnect && team.machines.some((m) => !m.mine) && (
        <>
          <h4>Team computers</h4>
          <ul className={styles.teamList}>
            {team.machines.filter((m) => !m.mine).map((m) => (
              <li key={m.deviceId} className={styles.teamRow}>
                <span className={styles.teamName}>
                  {m.name}<span className={styles.hint}>{m.ownerEmail ? ` · ${m.ownerEmail}` : ''}</span>
                </span>
                <Button
                  size="sm"
                  disabled={busy || !m.connectable}
                  onClick={() => void act(async () => {
                    const res = await teamConnect(team.id, m.deviceId);
                    if (!res.ok) throw new TeamsApiError('connect_failed', res.error);
                    setConnected(m.name);
                  }, () => {})}
                >
                  Connect
                </Button>
              </li>
            ))}
          </ul>
          {connected && <p className={styles.hint} role="status">{`Connected. ${connected}’s shared sessions now show with your other computers’.`}</p>}
        </>
      )}

      <div className={styles.accountDanger}>
        {team.role === 'owner' ? (
          <Button variant="danger" disabled={busy} onClick={() => void act(() => teamsApi.remove(team.id), onGone)}>Delete team</Button>
        ) : me ? (
          <Button variant="danger" disabled={busy} onClick={() => void act(() => teamsApi.removeMember(team.id, me), onGone)}>Leave team</Button>
        ) : null}
      </div>
    </div>
  );
}
