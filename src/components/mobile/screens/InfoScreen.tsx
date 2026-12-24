/**
 * InfoScreen — a session's Info (AASC-46, design §5.5): tap the session's title.
 *
 *   ‹      agent-manager-2
 *       Claude Code · Working · 1h 12m
 *   ┌ summary: status and run time, project, room, remark ✎, context, plan limits, free disk, who typed last
 *   (Call) (Terminal) (Pin) (Rename)
 *   SESSION   model/effort › · room › · alert level › · AI popups (●)
 *   OPEN      Queue › AI popups › Calls › (when any)
 *   ACTIONS   Restart | Resume · Switch agent · Fork · Clone · Kill session (red, confirms)
 *
 * Files, Agents and Notes are the session's own tabs; Manage rooms is in the Sessions list's ⋯ (Dec 25 2026).
 * It replaced the classic phone layout's header chips and ⋯ sheets (removed in
 * AASC-48), so everything those offered is here, and only what a paired phone
 * may do: no Share. Pin came back on Nov 2 2026 (the long-press menu) and here on Dec 19 2026 (plan D3).
 * Which device typed into the session last is said in plain words (any device drives it).
 */
import { useCallback, useState } from 'react';
import type { Session } from '@/types';
import { Banner, Button, EmptyState, ListRow, ListSection, Screen } from '../kit';
import ConnectionBanner from './ConnectionBanner';
import SessionQuickActions from './info/SessionQuickActions';
import SessionSummaryCard from './info/SessionSummaryCard';
import SessionSheets, { type SessionSheetKind } from './info/SessionSheets';
import { useSessionAlertValue } from './info/AlertLevelSheets';
import { currentAgent, sessionSwitchBlocker } from '@/lib/agentSwitch';
import { agentKindInfo } from '@/lib/agentKinds';
import { forkBlocker, useSessionActions } from './info/useSessionActions';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import { useRoomStore } from '@/stores/roomStore';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { useQueueStore } from '@/stores/queueStore';
import { useFloatingSessionsStore } from '@/stores/floatingSessionsStore';
import { callHistoryKey, useCallHistory, useVoiceCentralId } from '@/hooks/useCallHistory';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { infoPath, sessionHasChat, type InfoPage } from '@/lib/chat/phoneRoutes';
import { detectCli } from '@/lib/cliDetect';
import { faultLabel } from '@/lib/resumeWatchdog';
import { isAiPopupEnabled } from '@/lib/aiPopup';
import {
  infoSubtitle,
  modelBlocker,
  modelWords,
  restartBlocker,
} from '@/lib/chat/sessionInfoModel';
import { useClock } from '@/lib/chat/clock';
import styles from '@/styles/modules/mobile/SessionInfo.module.css';

function InfoBody({ session }: { session: Session }) {
  const { sessionId } = session;
  const push = usePhoneNavStore((s) => s.push);
  const showSegment = usePhoneNavStore((s) => s.showSegment);
  const room = useRoomStore((s) => s.rooms.find((r) => r.sessionIds.includes(sessionId)));
  const queued = useQueueStore((s) => s.queues.get(sessionId)?.length ?? 0);
  const popups = useFloatingSessionsStore((s) => s.floats.filter((f) => f.originSessionId === sessionId).length);
  const { busy, copy, resume, setAiPopups, setPinned } = useSessionActions();
  const alertValue = useSessionAlertValue(session);
  // Saved calls (Dec 15 2026): the row shows only once this phone has one to read back.
  const calls = useCallHistory(callHistoryKey(session, useVoiceCentralId()));
  const switchWhyNot = sessionSwitchBlocker(session);
  const runningAgent = currentAgent(session);
  const agentLabel = runningAgent ? agentKindInfo(runningAgent).label : undefined;
  const [sheet, setSheet] = useState<SessionSheetKind | null>(null);
  const to = useCallback((kind: SessionSheetKind) => () => setSheet(kind), []);
  const openPage = (page: InfoPage) => () => push(infoPath(sessionId, page));
  // The terminal stands over the session's Chat (a shell's is its own tab), with Info closed under it.
  const openTerminal = () => {
    const hasChat = sessionHasChat(detectCli(session));
    showSegment(sessionId, hasChat ? 'chat' : 'terminal', hasChat);
    if (hasChat) usePhoneNavStore.getState().openTerminal(sessionId, true);
  };
  // Model is the composer's model sheet (Oct 20 2026): one sheet, and the change goes out as
  // the composer sends it (queued behind a turn, /model before /effort). OpenCode and Antigravity
  // have no Chat, so no composer: their sheet opens here (Dec 25 2026).
  const openModel = () => {
    if (!sessionHasChat(detectCli(session))) { setSheet('model'); return; }
    useComposerDraftStore.getState().requestSheet(sessionId, 'model');
    showSegment(sessionId, 'chat', true);
  };

  const ended = session.status === 'ended';
  const model = modelWords(session);
  const modelWhyNot = modelBlocker(session);
  const restartWhyNot = restartBlocker(session);
  const forkWhyNot = forkBlocker(session);
  const busyReason = busy ? 'Working on it…' : undefined;

  return (
    <>
      {session.interruption && !ended && (
        <div className={styles.banner}>
          <Banner tone="error" title={`Stopped by ${faultLabel(session.interruption.kind)}`}>
            {session.interruption.line}
          </Banner>
        </div>
      )}
      <SessionSummaryCard session={session} onRemark={to('remark')} />
      <SessionQuickActions
        session={session}
        onTerminal={openTerminal}
        onPin={() => void setPinned(session, !session.pinned)}
        onRename={to('rename')}
      />
      <ListSection header="Session">
        <ListRow
          title="Model"
          value={model ?? 'Not reported yet'}
          chevron={!modelWhyNot}
          disabledReason={modelWhyNot ?? undefined}
          onClick={openModel}
        />
        <ListRow title="Room" value={room?.name ?? 'None'} chevron onClick={to('move-room')} />
        <ListRow
          title="Alert level"
          value={alertValue}
          chevron
          onClick={to('alert-level')}
        />
        <ListRow
          title="AI popups"
          subtitle="Select text to explain, translate or ask about it"
          toggle={{ checked: isAiPopupEnabled(session), onChange: (on) => void setAiPopups(session, on) }}
        />
      </ListSection>

      <ListSection header="Open">
        <ListRow title="Queue" value={queued > 0 ? String(queued) : undefined} chevron onClick={openPage('queue')} />
        <ListRow title="AI popups" value={popups > 0 ? `${popups} open` : undefined} chevron onClick={openPage('popups')} />
        {calls.calls.length > 0 && (
          <ListRow
            title="Calls"
            subtitle="Saved calls, to read back"
            value={calls.unreviewed > 0 ? `${calls.unreviewed} new` : String(calls.calls.length)}
            chevron
            onClick={openPage('calls')}
          />
        )}
      </ListSection>

      <ListSection header="Actions">
        {ended ? (
          <ListRow
            title={busy === 'resume' ? 'Resuming…' : 'Resume'}
            disabledReason={busyReason}
            onClick={() => void resume(sessionId)}
          />
        ) : (
          <ListRow title="Restart" disabledReason={restartWhyNot ?? undefined} onClick={to('restart')} />
        )}
        <ListRow
          title="Switch agent"
          value={agentLabel}
          disabledReason={switchWhyNot ?? undefined}
          chevron
          onClick={to('switch-agent')}
        />
        <ListRow
          title={busy === 'fork' ? 'Forking…' : 'Fork'}
          disabledReason={forkWhyNot ?? busyReason}
          onClick={() => void copy(sessionId, 'fork')}
        />
        <ListRow
          title={busy === 'clone' ? 'Cloning…' : 'Clone'}
          disabledReason={busyReason}
          onClick={() => void copy(sessionId, 'clone')}
        />
        <ListRow title="Kill session" destructive disabledReason={ended ? 'It has already ended.' : undefined} onClick={to('kill')} />
      </ListSection>

      <SessionSheets sessionId={sessionId} sheet={sheet} onSheet={setSheet} />
    </>
  );
}

export default function InfoScreen({ sessionId }: { sessionId: string }) {
  const session = useSessionStore((s) => s.sessions.get(sessionId));
  const snapshotReceived = useWsStore((s) => s.snapshotReceived);
  const pop = usePhoneNavStore((s) => s.pop);
  const now = useClock();

  if (!session) {
    return (
      <Screen title="Info" onBack={pop} backLabel="Back to the session" testId="phone-info-missing">
        <EmptyState
          live={!snapshotReceived}
          title={snapshotReceived ? 'This session isn’t here' : 'Loading…'}
          message={snapshotReceived ? 'It ended, or it isn’t shared with this phone.' : undefined}
          action={snapshotReceived ? <Button onClick={pop}>Back</Button> : undefined}
        />
      </Screen>
    );
  }
  return (
    <Screen
      title={sessionDisplayTitle(session)}
      subtitle={infoSubtitle(session, now)}
      onBack={pop}
      backLabel="Back to the session"
      banner={<ConnectionBanner />}
      testId="phone-info"
    >
      <InfoBody session={session} />
    </Screen>
  );
}
