/**
 * OfficeScene: the LIVE page's 3D view, an office with a desk per session, drawn from a fixed angle.
 *
 * Every store is read here in the DOM layer; the Canvas gets plain values (React error #185). What sits where comes from
 * lib/office; this file only joins the pieces and aims the camera.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import * as THREE from 'three';
import SceneOverlay from '@/components/3d/SceneOverlay';
import { OfficeCounts, OfficeMapButtons, useStyleMenu } from '@/components/office/OfficeControls';
import NewRoomPads from '@/components/office/NewRoomPads';
import OfficeStylePanel from '@/components/office/OfficeStylePanel';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useWindowActivity } from '@/hooks/useWindowActivity';
import { openSessionTerminal } from '@/lib/liveSession';
import { resolveDaylight } from '@/lib/office/daylight';
import type { OfficeLayout } from '@/lib/office/layout';
import { azimuthOf, clampZoom, fitView, paddingFor, turnBy, type OfficeViewState, type Size } from '@/lib/office/view';
import { resolveFrameloop } from '@/lib/sceneFrameloop';
import { useT } from '@/stores/languageStore';
import { useOfficeViewStore, type OfficeViewCommand } from '@/stores/officeViewStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useUiStore } from '@/stores/uiStore';
import { useOfficeStyle } from '@/hooks/useOfficeStyle';
import styles from '@/styles/modules/OfficeScene.module.css';
import CarryMarks from './CarryMarks';
import { robotAt } from './crew';
import OfficeLabels from './OfficeLabels';
import OfficeLoop from './OfficeLoop';
import OfficeShell from './OfficeShell';
import RobotCard from './RobotCard';
import { aim, createStage, resize } from './stage';
import { OFFICE_STYLES } from './styles';
import { paletteOf } from './styles/types';
import { useCarry } from './useCarry';
import { useOfficeCrew } from './useOfficeCrew';
import { useOfficePointer, type OfficeHover } from './useOfficePointer';

export interface OfficeSceneProps {
  /** Show only these sessions (a call's panel). Absent: everyone. */
  onlySessionIds?: ReadonlySet<string>;
  /** Move close to the first of these once it is in. */
  frameOn?: readonly string[];
}

const NOBODY: OfficeHover = { sessionId: null, roomId: null };
const SESSION_ZOOM = 128;
const ROOM_ZOOM = 150;
const HOME_ZOOM = 96;
const HEIGHT = 1.7;
/** The rings round a robot and the room it is carried over. */
const HIGHLIGHT = '#ffb52e';
/** Ground round the office that the whole view keeps in sight. */
const MARGIN = 1.15;

const homeView = ({ half }: OfficeLayout, size: Size, az: number, menuOpen: boolean, carrying: boolean): OfficeViewState =>
  fitView({ minX: -half[0] - MARGIN, maxX: half[0] + MARGIN, minZ: -half[1] - MARGIN, maxZ: half[1] + MARGIN, height: HEIGHT }, size, az, paddingFor(size, menuOpen, carrying), HOME_ZOOM);

export default function OfficeScene({ onlySessionIds, frameOn }: OfficeSceneProps) {
  const t = useT();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const { visible, focused } = useWindowActivity();
  const themeName = useSettingsStore((s) => s.themeName);
  const officeTime = useSettingsStore((s) => s.officeTime);
  const intensity = useSettingsStore((s) => s.animationIntensity);
  const speed = useSettingsStore((s) => s.animationSpeed);
  const selected = useSessionStore((s) => s.selectedSessionId);
  const selectSession = useSessionStore((s) => s.selectSession);
  // An open session, this computer's or another's, covers the whole LIVE page; a call's panel lies over that session, so
  // its own office goes on. A selected session that is gone shows no panel.
  const minimized = useUiStore((s) => s.detailPanelMinimized);
  const sessionOpen = useSessionStore((s) => s.selectedSessionId !== null && s.sessions.has(s.selectedSessionId));
  const remoteOpen = useRemoteViewStore((s) => s.shown !== null);
  const covered = !onlySessionIds && !minimized && (sessionOpen || remoteOpen);
  const frameloop = resolveFrameloop(visible, focused, covered);
  const styleId = useOfficeStyle();
  const style = OFFICE_STYLES[styleId];
  const dark = resolveDaylight(officeTime, themeName) === 'evening';
  const palette = useMemo(() => paletteOf(style, dark), [style, dark]);
  const names = useMemo(() => ({ noRoom: t('office.noRoom'), central: t('office.area.central'), working: t('office.area.working') }), [t]);
  const crew = useOfficeCrew(onlySessionIds, names, reducedMotion);
  const layout = crew?.layout ?? null;
  const inCall = onlySessionIds !== undefined;

  const [stage] = useState(createStage);
  const [turns, setTurns] = useState(0);
  const [hover, setHover] = useState<OfficeHover>(NOBODY);
  const [carded, setCarded] = useState<string | null>(null);
  const [styleOpen, toggleStyle, closeStyle] = useStyleMenu(covered);
  const surface = useRef<HTMLDivElement>(null);
  const { carry, held, onLift, onRelease } = useCarry(surface, stage, crew, inCall);
  const drop = carry?.drop ?? null;
  const carrying = drop !== null;
  /** Whole office in view: it is fitted again whenever a room grows or the window changes, until the person moves. */
  const atHome = useRef(true);
  const turnsRef = useRef(0);
  /** Who or what the view was last moved to: kept in view when the desks are arranged anew, until the person moves it. */
  const followed = useRef<Extract<OfficeViewCommand, { type: 'session' | 'room' }> | null>(null);
  const crewRef = useRef(crew);
  useEffect(() => { crewRef.current = crew; }, [crew]);

  const goHome = useCallback((atOnce: boolean) => {
    const el = surface.current;
    if (!layout || !el) return;
    resize(stage, { width: el.clientWidth, height: el.clientHeight });
    atHome.current = true;
    followed.current = null;
    aim(stage, homeView(layout, stage.size, azimuthOf(turnsRef.current), styleOpen, carrying), atOnce);
  }, [layout, stage, styleOpen, carrying]);

  const run = useCallback((command: OfficeViewCommand) => {
    const away = (target: OfficeViewState) => { atHome.current = false; aim(stage, target); };
    switch (command.type) {
      case 'home': return goHome(false);
      case 'zoom':
        // A room's own zoom would undo this one at the next change; a session keeps whatever zoom there is.
        if (followed.current?.type === 'room') followed.current = null;
        return away({ ...stage.target, zoom: clampZoom(stage.target.zoom * command.factor) });
      case 'turn': {
        turnsRef.current = turnBy(turnsRef.current, command.by);
        setTurns(turnsRef.current);
        if (atHome.current) return goHome(false);
        return aim(stage, { ...stage.target, az: azimuthOf(turnsRef.current) });
      }
      case 'session': {
        const spot = stage.spots.get(command.sessionId);
        if (!spot) return undefined;
        followed.current = command;
        return away({ ...stage.target, x: spot.x, z: spot.z, zoom: Math.max(stage.target.zoom, SESSION_ZOOM) });
      }
      case 'room': {
        const room = layout?.rooms.find((r) => r.id === command.roomId);
        const box = room && { minX: room.x - room.w / 2, maxX: room.x + room.w / 2, minZ: room.z - room.d / 2, maxZ: room.z + room.d / 2, height: HEIGHT };
        if (!box) return undefined;
        followed.current = command;
        return away(fitView(box, stage.size, azimuthOf(turnsRef.current), paddingFor(stage.size, styleOpen), ROOM_ZOOM));
      }
    }
  }, [goHome, layout, stage, styleOpen]);

  /** After the desks were arranged anew: back to whoever or whatever the view was on. */
  const follow = useCallback(() => {
    const on = followed.current;
    if (!on) return;
    if (on.type === 'room') { run(on); return; }
    const member = crewRef.current?.members.find((m) => m.leftAt === null && (m.person.id === on.sessionId || m.person.replaces === on.sessionId));
    if (!member) return;
    followed.current = { ...on, sessionId: member.person.id };
    aim(stage, { ...stage.target, ...robotAt(member) });
  }, [run, stage]);

  // The size of the office or of the window changed, the style menu opened or closed, or a robot was picked up or put down.
  const placed = useRef(false);
  useEffect(() => {
    const el = surface.current;
    if (!el || !layout) return undefined;
    if (atHome.current) goHome(!placed.current);
    else follow();
    placed.current = true;
    // The first call only reports the size it starts with; acting on it would cut the glide above short.
    let started = false;
    const watch = new ResizeObserver(() => { if (started && atHome.current) goHome(true); started = true; });
    watch.observe(el);
    return () => watch.disconnect();
  }, [layout, goHome, follow]);

  // Commands from the Rooms panel, the counts and the map buttons; one sent before this view opened is not replayed.
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; }, [run]);
  useEffect(() => useOfficeViewStore.subscribe((s, before) => {
    if (s.request && s.request !== before.request) runRef.current(s.request.command);
  }), []);

  // On the LIVE page a robot opens its session's terminal. In a call's panel the panel decides (CallFocus3D).
  useEffect(() => {
    const onSelect = (e: Event) => {
      const { sessionId } = (e as CustomEvent<{ sessionId: string }>).detail;
      if (inCall) selectSession(sessionId);
      else openSessionTerminal(sessionId);
      runRef.current({ type: 'session', sessionId });
    };
    window.addEventListener('robot-select', onSelect);
    return () => window.removeEventListener('robot-select', onSelect);
  }, [selectSession, inCall]);

  // A call's panel moves to the live call's robot, once it has a desk.
  const frameKey = frameOn?.join('|') ?? '';
  const present = crew?.members.map((m) => m.person.id).join('|') ?? '';
  const target = frameKey.split('|').find((id) => id && present.split('|').includes(id));
  useEffect(() => {
    if (!target) return undefined;
    const timer = setInterval(() => {
      if (!stage.spots.has(target)) return;
      clearInterval(timer);
      runRef.current({ type: 'session', sessionId: target });
    }, 60);
    return () => clearInterval(timer);
  }, [target, stage]);

  const pointer = useMemo(() => ({
    onLift,
    onRelease,
    onRobot: (sessionId: string) => { setTimeout(() => window.dispatchEvent(new CustomEvent('robot-select', { detail: { sessionId } })), 0); },
    onRoom: (roomId: string) => run({ type: 'room', roomId }),
    onHover: (next: OfficeHover) => setHover((h) => (h.sessionId === next.sessionId && h.roomId === next.roomId ? h : next)),
    onMoved: () => { atHome.current = false; followed.current = null; },
    layout,
  }), [run, layout, onLift, onRelease]);
  const pointerRef = useRef(pointer);
  useEffect(() => { pointerRef.current = pointer; }, [pointer]);
  useOfficePointer(surface, stage, pointerRef);

  const words = useMemo(() => ({ allow: t('office.kind.allow'), question: t('office.kind.question'), done: t('office.kind.done'), leaving: t('office.kind.leaving') }), [t]);
  const reach = layout ? Math.ceil(Math.hypot(...layout.half)) + 3 : 10;

  return (
    <div className={styles.scene} data-office-style={styleId} data-office-time={dark ? 'evening' : 'day'} data-carrying={drop ? 'yes' : undefined}>
      <div className={styles.surface} ref={surface}>
        <Canvas
          orthographic flat frameloop={frameloop} dpr={[1, 2]} shadows={{ type: THREE.PCFShadowMap, autoUpdate: false }}
          camera={{ position: [50, 50, 50], near: 0.1, far: 260, zoom: 60 }}
          gl={{ antialias: true, toneMapping: THREE.NeutralToneMapping, toneMappingExposure: dark ? 1.3 : 0.98, powerPreference: 'high-performance' }}
          events={undefined}
        >
          <color attach="background" args={[style.sky[dark ? 1 : 0]]} />
          {crew && layout && (
            <>
              <OfficeLoop
                stage={stage} members={crew.members} links={crew.links} palette={palette} highlight={HIGHLIGHT} dark={dark} reach={reach} selected={selected} hovered={hover.sessionId} words={words}
                motion={reducedMotion ? 0 : intensity / 100} speed={speed / 100} reducedMotion={reducedMotion} pumped={frameloop === 'demand'}
              />
              <OfficeShell layout={layout} style={style} dark={dark} turns={turns} stage={stage} />
              {drop?.type === 'room' && <CarryMarks place={drop.place} palette={palette} color={HIGHLIGHT} />}
            </>
          )}
        </Canvas>
      </div>
      {crew && layout && <OfficeLabels members={crew.members} layout={layout} stage={stage} hover={hover} selected={selected} carded={carded} held={held} />}
      <RobotCard stage={stage} surface={surface} hovered={covered ? null : hover.sessionId} covered={covered} inCall={inCall} onShown={setCarded} doing={crew?.members.find((m) => m.person.id === carded)?.person.bubble ?? null} />
      {crew && <OfficeCounts people={crew.people} hidden={crew.layout.hidden} />}
      {drop && <NewRoomPads drop={drop} />}
      <div className={styles.hud}>
        <OfficeMapButtons styleOpen={styleOpen} onStyle={toggleStyle} />
        {styleOpen ? <OfficeStylePanel onClose={closeStyle} /> : <SceneOverlay sessionCount={crew?.people.length ?? 0} />}
      </div>
    </div>
  );
}
