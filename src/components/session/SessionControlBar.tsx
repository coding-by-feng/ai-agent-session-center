/**
 * SessionControlBar — the selected session's toggles and room:
 * Resume (ended sessions only), the alert level · Share, and the room it is in.
 *
 * The alert level (Nov 25 2026, AlertLevelPicker) replaced Mute and Alert in Full; Lite keeps those two toggles
 * (the server maps them onto levels). Mute, Share and Alert are one control style, the shared Button as a toggle:
 * a fixed label and icon, the state in aria-pressed and the "on" fill (AASC-11). Kill is not here: it is
 * destructive, so it sits at the end of the header's title row (SessionSwitcher), away from these toggles.
 */
import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { muteSession, unmuteSession, alertSession, unalertSession } from '@/lib/alarmEngine';
import { showToast } from '@/components/ui/ToastContainer';
import Select from '@/components/ui/Select';
import type { SelectOption } from '@/components/ui/Select';
import Tooltip from '@/components/ui/Tooltip';
import Button from '@/components/ui/Button';
import { AlertIcon, MuteIcon, ResumeIcon, ShareIcon } from '@/components/ui/icons';
import { faultLabel } from '@/lib/resumeWatchdog';
import { usageLimitReset } from '@/lib/sessionStatusStyle';
import StatusGlyph from './StatusGlyph';
import { tooltips } from '@/lib/tooltips';
import { IS_LITE } from '@/lib/edition';
import AlertLevelPicker from './AlertLevelPicker';
import styles from '@/styles/modules/DetailPanel.module.css';

interface SessionControlBarProps {
  session: Session;
}

export default function SessionControlBar({ session }: SessionControlBarProps) {
  const toggleMute = useSessionStore((s) => s.toggleMute);
  const toggleAlert = useSessionStore((s) => s.toggleAlert);
  const toggleRemoteVisible = useSessionStore((s) => s.toggleRemoteVisible);
  const rooms = useRoomStore((s) => s.rooms);
  const addSession = useRoomStore((s) => s.addSession);
  const removeSessionFromRoom = useRoomStore((s) => s.removeSession);

  const [resuming, setResuming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const isDisconnected = session.status === 'ended';

  // Abort inflight resume fetch on unmount or session change
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, [session.sessionId]);

  // ---- Resume ----
  const handleResume = useCallback(async () => {
    if (resuming || !isDisconnected) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setResuming(true);
    try {
      const resp = await fetch(`/api/sessions/${session.sessionId}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
      });
      const data = await resp.json();
      if (data.ok) {
        showToast('Resuming Claude session in terminal', 'success');
      } else {
        showToast(data.error || 'Resume failed', 'error');
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      showToast((err as Error).message, 'error');
    } finally {
      setResuming(false);
    }
  }, [session.sessionId, resuming, isDisconnected]);

  // ---- Mute / Unmute ----
  const handleToggleMute = useCallback(() => {
    const muted = !session.muted;
    toggleMute(session.sessionId);
    if (muted) {
      muteSession(session.sessionId);
      showToast('Session muted', 'info');
    } else {
      unmuteSession(session.sessionId);
      showToast('Session unmuted', 'info');
    }
  }, [session.sessionId, session.muted, toggleMute]);

  // ---- Remote visibility ----
  // Optimistic, same shape as handleToggleMute below: flip the LOCAL store
  // first so the button changes on click, then let toggleRemoteVisible's
  // fire-and-forget fetch persist it. The previous version awaited the fetch
  // and only ever showed a toast — no local state changed either way, so the
  // button never visually flipped; only a full reload picked up the write the
  // server had already made. The authoritative gate stays server-side in
  // sessionVisibility.ts regardless of what this optimistic flip shows.
  const handleToggleRemoteVisible = useCallback(() => {
    const next = !session.remoteVisible;
    toggleRemoteVisible(session.sessionId);
    showToast(
      next
        ? 'Session is now visible to your other devices'
        : 'Session is now hidden from other devices',
      'info',
    );
  }, [session.sessionId, session.remoteVisible, toggleRemoteVisible]);

  // ---- Alert toggle ----
  const handleToggleAlert = useCallback(() => {
    const alerted = !session.alerted;
    toggleAlert(session.sessionId);
    if (alerted) {
      alertSession(session.sessionId);
      showToast('Alert ON — loud sound, a glowing card and a notification when it finishes or needs you', 'success');
    } else {
      unalertSession(session.sessionId);
      showToast('Alert OFF', 'info');
    }
  }, [session.sessionId, session.alerted, toggleAlert]);

  // ---- Room select ----
  const handleRoomChange = useCallback(
    (roomId: string) => {
      for (const r of rooms) {
        if (r.sessionIds.includes(session.sessionId)) {
          removeSessionFromRoom(r.id, session.sessionId);
        }
      }
      if (roomId) {
        addSession(roomId, session.sessionId);
        showToast('Moved to room', 'info');
      } else {
        showToast('Removed from room', 'info');
      }
    },
    [session.sessionId, rooms, addSession, removeSessionFromRoom],
  );

  const currentRoomId = rooms.find((r) =>
    r.sessionIds.includes(session.sessionId),
  )?.id || '';

  const roomOptions = useMemo<SelectOption[]>(() => [
    { value: '', label: 'No room' },
    ...rooms.map((r) => ({ value: r.id, label: r.name })),
  ], [rooms]);

  return (
    <div className={styles.ctrlBar}>
      {session.interruption && (session.interruption.kind === 'usage_limit' ? (
        <span
          className={styles.ctrlInterrupted}
          title={`Stopped on the usage limit: nothing runs until the plan resets it.\n${session.interruption.line}`}
        >
          <StatusGlyph status="limit" /> {faultLabel(session.interruption.kind)}
          {usageLimitReset(session.interruption.line) ? ` · ${usageLimitReset(session.interruption.line)}` : ''}
        </span>
      ) : (
        <span
          className={styles.ctrlInterrupted}
          title={`Turn ended on a transient failure, not a finished task:\n${session.interruption.line}`}
        >
          ⚠ {faultLabel(session.interruption.kind)}
        </span>
      ))}
      {isDisconnected && (
        <Tooltip {...tooltips.ctrlResume}>
          <Button
            size="sm"
            variant="primary"
            icon={<ResumeIcon />}
            onClick={handleResume}
            disabled={resuming}
            aria-busy={resuming || undefined}
          >
            {resuming ? 'Resuming…' : 'Resume'}
          </Button>
        </Tooltip>
      )}
      <span className={styles.ctrlToggles}>
        {IS_LITE ? (
          <Tooltip {...(session.muted ? tooltips.ctrlUnmute : tooltips.ctrlMute)}>
            <Button size="sm" icon={<MuteIcon />} pressed={!!session.muted} onClick={handleToggleMute}>
              Mute
            </Button>
          </Tooltip>
        ) : (
          <AlertLevelPicker session={session} />
        )}
        <Tooltip {...(session.remoteVisible ? tooltips.ctrlRemoteVisibleOn : tooltips.ctrlRemoteVisibleOff)}>
          {/* The word is hidden in the left rail only (Dec 2 2026), where it stays the button's name;
              the pressed state and the tooltip say on or off there. */}
          <Button size="sm" icon={<ShareIcon />} pressed={!!session.remoteVisible} onClick={handleToggleRemoteVisible} className={styles.ctrlShareBtn}>
            <span className={styles.ctrlShareLabel}>Share</span>
          </Button>
        </Tooltip>
        {IS_LITE && (
          <Tooltip {...(session.alerted ? tooltips.ctrlAlertOn : tooltips.ctrlAlertOff)}>
            <Button size="sm" icon={<AlertIcon />} pressed={!!session.alerted} onClick={handleToggleAlert}>
              Alert
            </Button>
          </Tooltip>
        )}
      </span>

      {/* Room select */}
      <Select
        value={currentRoomId}
        onChange={handleRoomChange}
        options={roomOptions}
        className={styles.roomSelect}
        title="The room this session is in"
      />
    </div>
  );
}
