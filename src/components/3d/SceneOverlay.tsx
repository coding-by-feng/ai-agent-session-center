/**
 * SceneOverlay — 2D HUD overlay on top of the 3D office (and the 3D-off
 * LIVE board): session count, sound and 3D toggles, and room management.
 *
 * All styling is in SceneOverlay.module.css (AASC-11): it used inline styles, so
 * hover was painted from JS and there was no keyboard focus or pressed state.
 */
import { Fragment, useMemo, useState, useCallback, useEffect, useRef } from 'react';
import { IS_LITE } from '@/lib/edition';
import { useSessionStore } from '@/stores/sessionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useOfficeViewStore } from '@/stores/officeViewStore';
import { soundEngine } from '@/lib/soundEngine';
import { newRoomName } from '@/lib/office/putDown';
import { roomsInTreeOrder } from '@/lib/roomOrder';
import { PURPOSE_ICONS } from '@/lib/roomPurpose';
import { requestRoomChange, useIsRoomWriter } from '@/lib/roomSync';
import { isSubRoom, slotRoomOf } from '@/lib/roomTree';
import PurposePicker from '@/components/office/PurposePicker';
import { showToast } from '@/components/ui/ToastContainer';
import { useT } from '@/stores/languageStore';
import type { RoomOp } from '@/types';
import styles from '@/styles/modules/SceneOverlay.module.css';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface SceneOverlayProps {
  sessionCount: number;
}

// ---------------------------------------------------------------------------
// Room Management Panel (collapsed by default)
// ---------------------------------------------------------------------------

/** `picking` for the room that is not there yet. */
const NEW_ROOM = '';

function RoomPanel() {
  const rooms = useRoomStore((s) => s.rooms);
  const createRoom = useRoomStore((s) => s.createRoom);
  const renameRoom = useRoomStore((s) => s.renameRoom);
  const deleteRoom = useRoomStore((s) => s.deleteRoom);
  const sessions = useSessionStore((s) => s.sessions);
  const send = useOfficeViewStore((s) => s.send);

  const [expanded, setExpanded] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  /** Whose purposes are open: a room's, or the new room's. */
  const [picking, setPicking] = useState<string | null>(null);
  const t = useT();
  const isWriter = useIsRoomWriter();
  const change = (op: RoomOp) => {
    setPicking(null);
    void requestRoomChange(op, isWriter).then((outcome) => { if (!outcome.ok) showToast(outcome.message, 'error'); });
  };

  const handleCreateRoom = useCallback(() => {
    const roomNum = rooms.length + 1;
    createRoom(`Room ${roomNum}`);
  }, [rooms.length, createRoom]);

  const startRename = useCallback((room: Room) => {
    setEditingId(room.id);
    setEditName(room.name);
  }, []);

  const commitRename = useCallback(() => {
    if (editingId && editName.trim()) {
      renameRoom(editingId, editName.trim());
    }
    setEditingId(null);
    setEditName('');
  }, [editingId, editName, renameRoom]);

  const handleResetView = useCallback(() => send({ type: 'home' }), [send]);

  // The order of the session list and of the office's rooms.
  const sortedRooms = useMemo(() => roomsInTreeOrder(rooms), [rooms]);
  // With 3D off there is no office to look round: no Overview, and a room's name is only its name.
  const hasOffice = useSettingsStore((s) => s.scene3dEnabled) && !IS_LITE;

  return (
    <div className={styles.rooms}>
      <button
        type="button"
        className={styles.roomsToggle}
        // The Getting started guide's Room step rings it (lib/guideHighlight.ts).
        data-guide="rooms"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
      >
        <span>Rooms ({rooms.length})</span>
        <span aria-hidden="true">{expanded ? '\u25B4' : '\u25BE'}</span>
      </button>

      {expanded && (
        <div className={styles.roomList}>
          {/* Overview (reset camera) button */}
          {hasOffice && (
            <button type="button" className={styles.hudButton} onClick={handleResetView}>
              Overview
            </button>
          )}

          {/* The rooms scroll between Overview and + New Room (Dec 5 2026): 16 rooms as
              two-line 46px cards made the panel almost full height. */}
          <div className={styles.roomScroll} data-testid="room-scroll">
          {sortedRooms.map((room) => {
            const activeCount = room.sessionIds.filter((id) => {
              const s = sessions.get(id);
              return s && s.status !== 'ended';
            }).length;
            const editing = editingId === room.id;
            const countLabel = `${activeCount} session${activeCount !== 1 ? 's' : ''}`;
            const label = (
              <>
                <span className={styles.roomLabel}>{room.name}</span>
                {activeCount > 0 && (
                  <span className={styles.roomCount} title={countLabel}>
                    {activeCount}
                  </span>
                )}
              </>
            );

            // A sub-room is a part of its room's floor, and that room's furniture stands there.
            const furnished = hasOffice && !editing && !isSubRoom(rooms, room);

            return (
              <Fragment key={room.id}>
              <div className={styles.room}>
                {editing ? (
                  <input
                    className={styles.roomInput}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); }}
                    aria-label={`Room name for ${room.name}`}
                    autoFocus
                  />
                ) : !hasOffice ? (
                  <span className={`${styles.roomName} ${styles.roomNameStill}`}>{label}</span>
                ) : (
                  // A real button (it was a clickable div): the camera move is
                  // reachable from the keyboard now.
                  <button
                    type="button"
                    className={styles.roomName}
                    aria-label={activeCount > 0 ? `Show room ${room.name} (${countLabel})` : `Show room ${room.name}`}
                    // A sub-room is a part of its top room's floor (Dec 14 2026).
                    onClick={() => send({ type: 'room', roomId: slotRoomOf(rooms, room).id })}
                  >
                    {label}
                  </button>
                )}

                {!editing && (
                  <span className={styles.roomActions}>
                    {furnished && (
                      <button
                        type="button"
                        className={styles.roomIcon}
                        onClick={() => setPicking(picking === room.id ? null : room.id)}
                        title={t('office.purpose')}
                        aria-label={t('office.purpose.change', { name: room.name })}
                        aria-expanded={picking === room.id}
                      >
                        {room.purpose ? PURPOSE_ICONS[room.purpose] : '\u25C7'}
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.roomIcon}
                      onClick={() => startRename(room)}
                      title="Rename"
                      aria-label={`Rename room ${room.name}`}
                    >
                      &#9998;
                    </button>
                    <button
                      type="button"
                      className={`${styles.roomIcon} ${styles.roomIconDanger}`}
                      onClick={() => deleteRoom(room.id)}
                      title="Delete room"
                      aria-label={`Delete room ${room.name}`}
                    >
                      &times;
                    </button>
                  </span>
                )}
              </div>
              {furnished && picking === room.id && (
                <PurposePicker value={room.purpose ?? null} onPick={(purpose) => change({ type: 'purpose', roomId: room.id, purpose })} />
              )}
              </Fragment>
            );
          })}

          </div>

          {rooms.length === 0 && <div className={styles.empty}>No rooms yet</div>}

          <button type="button" className={`${styles.hudButton} ${styles.hudButtonNew}`} onClick={hasOffice ? () => setPicking(picking === NEW_ROOM ? null : NEW_ROOM) : handleCreateRoom} aria-expanded={hasOffice ? picking === NEW_ROOM : undefined}>
            + New Room
          </button>
          {hasOffice && picking === NEW_ROOM && (
            <PurposePicker onPick={(purpose) => change({ type: 'create', name: newRoomName(purpose, t), ...(purpose && { purpose }) })} />
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main Component
// ---------------------------------------------------------------------------

export default function SceneOverlay({ sessionCount }: SceneOverlayProps) {
  const soundEnabled = useSettingsStore((s) => s.soundSettings.enabled);
  const updateSoundSettings = useSettingsStore((s) => s.updateSoundSettings);
  const scene3dEnabled = useSettingsStore((s) => s.scene3dEnabled);
  const setScene3dEnabled = useSettingsStore((s) => s.setScene3dEnabled);

  // The board below keeps clear of this panel with a bottom gutter
  // (--hud-clear-bottom on LiveView's .flatRoot, 232px by default). With the rooms
  // list open the panel grows up to 100vh - 80px, past that default, and covered
  // the last row's right card even at the scroll end (AASC-11 review). So the panel
  // publishes its real footprint — height + 16px from the edge + a 16px gap — on
  // its parent while it is mounted.
  const overlayRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = overlayRef.current?.parentElement;
    const panel = panelRef.current;
    if (!host || !panel || typeof ResizeObserver === 'undefined') return;
    const publish = () => {
      host.style.setProperty('--hud-clear-bottom', `${Math.ceil(panel.getBoundingClientRect().height) + 32}px`);
    };
    const ro = new ResizeObserver(publish);
    ro.observe(panel);
    publish();
    return () => {
      ro.disconnect();
      host.style.removeProperty('--hud-clear-bottom');
    };
  }, []);

  const toggleMute = () => {
    const newEnabled = !soundEnabled;
    updateSoundSettings({ enabled: newEnabled });
    if (newEnabled) {
      soundEngine.unlock();
    }
  };

  return (
    <div className={styles.overlay} ref={overlayRef}>
      {/* Bottom-right panel */}
      <div className={styles.panel} ref={panelRef}>
        <div className={styles.caption}>Units Online</div>
        <div className={styles.count}>{sessionCount}</div>

        {/* Sound and 3D are toggles: the label says the state, aria-pressed says it to a screen reader. */}
        <button
          type="button"
          className={`${styles.hudButton} ${soundEnabled ? '' : styles.hudButtonOffDanger}`}
          onClick={toggleMute}
          // A fixed name with aria-pressed: the visible label changes with the state,
          // and "Muted, not pressed" would contradict itself.
          aria-label="Sound"
          aria-pressed={soundEnabled}
        >
          {soundEnabled ? 'Sound On' : 'Muted'}
        </button>

        {!IS_LITE && (
          <button
            type="button"
            className={`${styles.hudButton} ${scene3dEnabled ? '' : styles.hudButtonOffWarning}`}
            onClick={() => setScene3dEnabled(!scene3dEnabled)}
            title={scene3dEnabled ? 'Disable 3D scene to save CPU/GPU' : 'Enable 3D scene'}
            aria-label="3D scene"
            aria-pressed={scene3dEnabled}
          >
            {scene3dEnabled ? '3D On' : '3D Off'}
          </button>
        )}

        <RoomPanel />
      </div>
    </div>
  );
}
