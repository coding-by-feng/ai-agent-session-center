/**
 * AlertLevelSheets — alert levels on the phone (Dec 15 2026), the desktop's AlertLevelPicker and RoomAlertLevelPicker
 * as sheets: Silent, Quiet, Normal, Loud or Urgent, or follow the room (a session) or the default (a room). Each level's
 * line is what the Mac's Settings ▸ Sound ▸ Alert levels says it does, read from the Mac (`GET /alert-levels`).
 *
 * A session's level is `PUT /sessions/:id/alert-level`; a room's is a room op the Mac applies (`requestRoomChange`),
 * which it refuses when the level would reach a session this phone can't see.
 */
import { useEffect } from 'react';
import { ListRow, ListSection, Sheet } from '../../kit';
import { SuccessIcon } from '../../kit/kitIcons';
import { useAlertConfigStore } from '@/stores/alertConfigStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { unalertSession, unmuteSession } from '@/lib/alarmEngine';
import { ALERT_LEVELS, ALERT_LEVEL_LABEL, alertLevelSummary, type AlertLevel } from '@/lib/attention';
import { useSessionAlert } from '@/lib/sessionAlertLevel';
import { requestRoomChange, useIsRoomWriter } from '@/lib/roomSync';
import { showToast } from '@/components/ui/ToastContainer';
import type { Session } from '@/types';
import styles from '@/styles/modules/mobile/ComposerSheets.module.css';

const FIT_LARGE = ['fit', 'large'] as const;

function Check({ on }: { on: boolean }) {
  return on ? <span className={styles.check} aria-label="Current"><SuccessIcon /></span> : null;
}

/** Reads the Mac's level table once a sheet opens: the phone otherwise keeps the defaults. */
function useAlertTable(open: boolean) {
  useEffect(() => {
    if (open) void useAlertConfigStore.getState().load();
  }, [open]);
  return useAlertConfigStore((s) => s.config);
}

/** The session's level as the Info row shows it: "Loud", or "Normal (room)". */
export function useSessionAlertValue(session: Session): string {
  const alert = useSessionAlert(session);
  const name = ALERT_LEVEL_LABEL[alert.level];
  return alert.source === 'session' ? name : `${name} (${alert.source})`;
}

export function SessionAlertLevelSheet({ session, open, onClose }: { session: Session; open: boolean; onClose: () => void }) {
  const config = useAlertTable(open);
  const alert = useSessionAlert(session);
  const { sessionId } = session;

  const choose = (level: AlertLevel | null) => {
    // A Mute or Loud alerts switch flipped on this phone before levels must not outlive the choice (alarmEngine).
    unmuteSession(sessionId);
    unalertSession(sessionId);
    useSessionStore.getState().setAlertLevel(sessionId, level);
    showToast(level ? `Alert level: ${ALERT_LEVEL_LABEL[level]}` : 'It follows its room and the default again', 'info');
    onClose();
  };

  const followWhat = alert.roomLevel ? 'room' : 'default';
  return (
    <Sheet open={open} onClose={onClose} title="Alert level" detents={FIT_LARGE} testId="session-alert-level-sheet">
      <ListSection footer="How loud this session is when it needs you or finishes. Your Mac sets what each level does.">
        <ListRow
          title={`Follow ${followWhat} (${ALERT_LEVEL_LABEL[alert.followed]})`}
          subtitle={alert.roomLevel ? 'Use its room’s level' : 'Use the default level from your Mac'}
          trailing={<Check on={alert.source !== 'session'} />}
          onClick={() => choose(null)}
          tall
        />
        {ALERT_LEVELS.map((level) => (
          <ListRow
            key={level}
            title={ALERT_LEVEL_LABEL[level]}
            subtitle={alertLevelSummary(config.levels[level])}
            trailing={<Check on={alert.source === 'session' && alert.level === level} />}
            onClick={() => choose(level)}
            tall
          />
        ))}
      </ListSection>
      <ListSection label="Card effect">
        <ListRow
          title="Card effect"
          subtitle="Its card shakes and glows as its level says"
          toggle={{ checked: session.cardEffectOff !== true, onChange: (on) => useSessionStore.getState().setCardEffect(sessionId, on) }}
          tall
        />
      </ListSection>
    </Sheet>
  );
}

export function RoomAlertLevelSheet({ roomId, onClose }: { roomId: string | null; onClose: () => void }) {
  const open = roomId !== null;
  const config = useAlertTable(open);
  const room = useRoomStore((s) => s.rooms.find((r) => r.id === roomId));
  const isWriter = useIsRoomWriter();

  const choose = async (level: AlertLevel | null) => {
    if (!room) return;
    onClose();
    const outcome = await requestRoomChange({ type: 'alert-level', roomId: room.id, level }, isWriter);
    showToast(
      outcome.ok ? (level ? `“${room.name}”: ${ALERT_LEVEL_LABEL[level]}` : `“${room.name}” follows the default again`) : outcome.message,
      outcome.ok ? 'info' : 'error',
    );
  };

  return (
    <Sheet open={open && !!room} onClose={onClose} title={room ? `Alert level of “${room.name}”` : 'Alert level'} detents={FIT_LARGE} testId="room-alert-level-sheet">
      {room && (
        <ListSection footer="For its sessions without a level of their own, and its sub-rooms without one.">
          <ListRow
            title={`Follow default (${ALERT_LEVEL_LABEL[config.defaultLevel]})`}
            trailing={<Check on={room.alertLevel === undefined} />}
            onClick={() => void choose(null)}
          />
          {ALERT_LEVELS.map((level) => (
            <ListRow
              key={level}
              title={ALERT_LEVEL_LABEL[level]}
              subtitle={alertLevelSummary(config.levels[level])}
              trailing={<Check on={room.alertLevel === level} />}
              onClick={() => void choose(level)}
              tall
            />
          ))}
        </ListSection>
      )}
    </Sheet>
  );
}
