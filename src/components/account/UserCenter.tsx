/**
 * UserCenter — Settings › Account (Dec 28 2026): the one place for who is signed in, every device, and this
 * computer's own access. It replaced three: the header panel's "This computer" tab, the Cloud account window and
 * RESOURCES › Machines. An overview that says how things stand, and a page behind each row.
 *
 * While Settings searches, every page shows at once, so its settings can be found; the search hides what doesn't match.
 * Lite has the same page without the account, teams and sync. Loaded lazily with Settings.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import CloudTeams from '@/components/resources/cloud/CloudTeams';
import CloudSessionProvider from '@/components/resources/cloud/CloudSessionProvider';
import { useCloudSession } from '@/components/resources/cloud/cloudSession';
import { usePageCloudSession } from '@/components/resources/cloud/pageCloudSession';
import { useAccountOffered } from '@/components/settings/accountOffered';
import { usePairings } from '@/hooks/usePairings';
import { teamsApi, type TeamsOverview } from '@/lib/teamsApi';
import { useT } from '@/stores/languageStore';
import { useUiStore, type UserCenterView } from '@/stores/uiStore';
import settings from '@/styles/modules/Settings.module.css';
import styles from '@/styles/modules/UserCenter.module.css';
import AccountHeader from './AccountHeader';
import AddDevice from './AddDevice';
import DeviceList from './DeviceList';
import { Chevron } from './icons';
import NeedsYou from './NeedsYou';
import { PageHead } from './parts';
import SyncPage from './SyncPage';
import { useAccountDeletion } from './useAccountDeletion';
import ThisComputerPage from './ThisComputerPage';
import { useAgendaSync } from './useAgendaSync';
import { useNotesSync } from './useNotesSync';
import { useRemoteAccessView } from './useRemoteAccessView';
import { useFlag } from './useSharing';
import { useSignIn } from './useSignIn';
import { useUserCenterDevices, workingBinding } from './useUserCenterDevices';

type Page = Exclude<UserCenterView, 'home'>;

export default function UserCenter({ searching = false }: { searching?: boolean }) {
  // One element whichever session it uses, so a page arriving or leaving never remounts the center mid-action.
  const page = usePageCloudSession();
  return <CloudSessionProvider borrow={page}><Center searching={searching} /></CloudSessionProvider>;
}

/** Whether this computer asks other devices for a password; null until the server says. */
function usePasswordOn(): [boolean | null, () => void] {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/auth/status', { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok || controller.signal.aborted) return;
        setOn(((await res.json()) as { passwordRequired?: boolean }).passwordRequired === true);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return [on, () => setOn(true)];
}

function useTeams(enabled: boolean): TeamsOverview | null {
  const [teams, setTeams] = useState<TeamsOverview | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    // A service without teams says so with an error: the row then stays away.
    teamsApi.overview().then((next) => { if (live) setTeams(next); }, () => { if (live) setTeams(null); });
    return () => { live = false; };
  }, [enabled]);
  return enabled ? teams : null;
}

function Center({ searching }: { searching: boolean }) {
  const t = useT();
  const session = useCloudSession();
  const account = useAccountOffered();
  const view = useUiStore((s) => s.userCenterView);
  const setView = useUiStore((s) => s.setUserCenterView);
  const pairings = usePairings();
  const devices = useUserCenterDevices(session, pairings, account);
  const signIn = useSignIn(session);
  const notes = useNotesSync(session);
  const remoteAccess = useRemoteAccessView();
  const signedIn = account && workingBinding(session) !== null;
  const agenda = useAgendaSync(signedIn);
  const deletion = useAccountDeletion(session);
  const teams = useTeams(signedIn && view === 'home');
  const [password, passwordSet] = usePasswordOn();
  const shareNew = useFlag('/api/sharing-default', 'shareNewSessions');
  const secrets = useFlag('/api/phone-secrets', 'showSecretsOnPhones');
  const root = useRef<HTMLDivElement>(null);
  const { now } = pairings;

  const back = () => {
    const from = view;
    setView('home');
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-page="${from}"]`)?.focus());
  };

  const computerPage = (
    <ThisComputerPage
      password={password} onPassword={passwordSet} shareNew={shareNew} secrets={secrets}
      pairings={pairings} remoteAccess={remoteAccess} signedIn={signedIn}
    />
  );
  const syncPage = <SyncPage session={session} signIn={signIn} signedIn={signedIn} agenda={agenda} notes={notes} deletion={deletion} now={now} />;
  const list = (
    <DeviceList
      devices={devices} pairings={pairings} remoteAccess={remoteAccess.view} signedIn={signedIn}
      onAdd={searching ? null : () => setView('add')}
    />
  );

  if (searching) {
    return <div className={styles.center}>{list}{computerPage}{account && syncPage}</div>;
  }

  if (view !== 'home') {
    const pages: Record<Page, { title: string; body: ReactNode } | null> = {
      computer: { title: t('uc.thisComputer'), body: computerPage },
      teams: signedIn ? { title: t('uc.teams'), body: <CloudTeams titled={false} /> } : null,
      sync: account ? { title: t(signedIn ? 'uc.sync' : 'uc.connection'), body: syncPage } : null,
      add: {
        title: t('uc.add'),
        body: <AddDevice pairings={pairings} signedIn={signedIn} remotes={devices.canOpen ? { api: devices.api, list: devices.remotes } : null} />,
      },
    };
    const page = pages[view];
    if (page) {
      return (
        <div className={styles.center} key={view}>
          <PageHead title={page.title} onBack={back} backLabel={account ? undefined : t('uc.devices')} />
          {page.body}
        </div>
      );
    }
  }

  const tailscale = remoteAccess.view?.tailscale.state === 'connected';
  const computerSays = [
    password === null ? null : t(password ? 'uc.password.on' : 'uc.password.off'),
    shareNew.on === null ? null : t(shareNew.on ? 'uc.share.on' : 'uc.share.off'),
    tailscale ? t('uc.tailscale.on') : null,
  ].filter(Boolean).join(' · ');
  const syncSays = [
    t(agenda?.state === 'synced' ? 'uc.agenda.on' : 'uc.agenda.wait'),
    t(notes.where === 'synced' ? 'uc.notes.synced' : 'uc.notes.local'),
  ].join(' · ');

  return (
    <div className={styles.center} ref={root}>
      {account && (
        <section className={settings.section}>
          <AccountHeader
            session={session} signIn={signIn} devices={devices.account.devices} now={now}
            syncedAt={agenda?.state === 'synced' ? agenda.lastSyncAt : null} onDevicesChanged={devices.account.refresh}
          />
        </section>
      )}
      <NeedsYou
        pairings={pairings} remotes={devices.remotes} password={password} noteConflicts={account ? notes.notes.conflicts.length : 0}
        onSetPassword={() => setView('computer')} onReviewNotes={() => setView('sync')}
      />
      {list}
      <ul className={styles.box}>
        <PageRow page="computer" title={t('uc.thisComputer')} detail={computerSays} onOpen={setView} />
        {signedIn && teams && <PageRow page="teams" title={t('uc.teams')} detail={teamsLine(t, teams)} onOpen={setView} />}
        {account && <PageRow page="sync" title={t(signedIn ? 'uc.sync' : 'uc.connection')} detail={signedIn ? syncSays : t('uc.connection.hint')} onOpen={setView} />}
      </ul>
    </div>
  );
}

function teamsLine(t: ReturnType<typeof useT>, { groups, invites }: TeamsOverview): string {
  if (invites.length > 0) return t(invites.length === 1 ? 'uc.teams.invited.one' : 'uc.teams.invited', { count: invites.length });
  if (groups.length === 0) return t('uc.teams.none');
  if (groups.length > 1) return t('uc.teams.count', { count: groups.length });
  const [team] = groups;
  const people = t(team.memberCount === 1 ? 'uc.teams.people.one' : 'uc.teams.people', { count: team.memberCount });
  const computers = t(team.machineCount === 1 ? 'uc.teams.computers.one' : 'uc.teams.computers', { count: team.machineCount });
  return `${team.name} · ${people}, ${computers}`;
}

function PageRow({ page, title, detail, onOpen }: { page: Page; title: string; detail: string; onOpen: (view: UserCenterView) => void }) {
  return (
    <li className={styles.navItem}>
      <div className={`${styles.row} ${styles.canOpen}`}>
        <div className={styles.rowText}>
          <div className={styles.title}>
            <button type="button" className={styles.expand} data-page={page} onClick={() => onOpen(page)}>{title}</button>
          </div>
          <div className={styles.sub}>{detail}</div>
        </div>
        <Chevron to="right" className={styles.chevron} />
      </div>
    </li>
  );
}
