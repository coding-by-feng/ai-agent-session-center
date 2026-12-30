/** The one frame loop of the office: glides the camera, turns the sun with it, moves the crew, then the labels. */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { carriedTo } from '@/lib/office/carry';
import { UNFOCUSED_FRAME_MS } from '@/lib/sceneFrameloop';
import { placeCamera, redrawShadows } from './camera';
import { Crew, type CrewMember } from './crew';
import type { CrewLink } from './helperLines';
import { releaseMaterials } from './materials';
import { releaseRobotParts } from './robotParts';
import { advanceStage, aim, resize, type OfficeStage } from './stage';
import type { Palette } from './styles/types';
import type { TagWord } from './wordTags';

/** Shadows are redrawn this often while only the robots move; at once while the camera turns. */
const SHADOW_EVERY = 0.05;
const SUN: readonly [number, number, number] = [-6, 17, 9];
const FILL: readonly [number, number, number] = [12, 9, 6];
const LIGHT = {
  day: { hemi: ['#ffffff', '#bfc9d6', 1.6], sun: ['#fff1dc', 2.35], fill: ['#dbe7ff', 0.55] },
  evening: { hemi: ['#aebde6', '#2a3050', 2.6], sun: ['#b8c8ff', 2.1], fill: ['#ffd9a8', 0.5] },
} as const;

/** A direction that turns with the camera, so the light always comes from behind the viewer's shoulder. */
function turned([x, y, z]: readonly [number, number, number], angle: number, out: THREE.Vector3): THREE.Vector3 {
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  return out.set(x * cos + z * sin, y, z * cos - x * sin);
}

export interface OfficeLoopProps {
  stage: OfficeStage; members: readonly CrewMember[]; links: readonly CrewLink[]; palette: Palette; highlight: string; dark: boolean;
  /** Reach of the office from its middle, for the shadows. */ reach: number;
  selected: string | null; /** The robot under the pointer. */ hovered: string | null; words: Readonly<Record<TagWord, string>>; motion: number; speed: number; reducedMotion: boolean; pumped: boolean;
}

export default function OfficeLoop(props: OfficeLoopProps) {
  const { stage, members, links, palette, highlight, dark, reach, words, pumped } = props;
  const crew = useMemo(() => new Crew(stage.spots), [stage]);
  const { camera, gl, invalidate } = useThree();
  const sun = useRef<THREE.DirectionalLight>(null);
  const fill = useRef<THREE.DirectionalLight>(null);
  const shadowAt = useRef(-1);
  const light = LIGHT[dark ? 'evening' : 'day'];

  useEffect(() => () => {
    crew.dispose();
    // What every office shares: one still open (LIVE's, a call's) makes its copies again.
    releaseMaterials();
    releaseRobotParts();
  }, [crew]);
  useEffect(() => crew.setPalette(palette, highlight), [crew, palette, highlight]);
  useEffect(() => crew.tags.setWords(words), [crew, words]);
  useEffect(() => { crew.sync(members); crew.lines.set(links); }, [crew, members, links]);
  useEffect(() => { shadowAt.current = -1; }, [members, palette, reach]);
  useEffect(() => {
    if (!pumped) return undefined;
    const timer = setInterval(() => invalidate(), UNFOCUSED_FRAME_MS);
    return () => clearInterval(timer);
  }, [pumped, invalidate]);

  useFrame(({ size, clock }, delta) => {
    const dt = Math.min(delta, 0.12);
    resize(stage, size);
    const angle = stage.view.az;
    if (props.reducedMotion) aim(stage, stage.target, true);
    else advanceStage(stage, dt);
    const { zoom, az } = stage.view;
    placeCamera(camera, stage.view);
    const from = az - Math.PI / 4;
    if (sun.current) turned(SUN, from, sun.current.position);
    if (fill.current) turned(FILL, from, fill.current.position);
    const t = clock.elapsedTime;
    const carried = stage.carried && { id: stage.carried.id, ...carriedTo(stage.carried, stage.view, stage.size) };
    crew.update({ t, dt, now: performance.now(), az, zoom, width: size.width, height: size.height, motion: props.motion, speed: props.speed, instant: props.reducedMotion, selected: props.selected, hovered: props.hovered, carried });
    // The clock starts again at 0 whenever the loop stops or slows down, so an earlier time counts as due.
    if (angle !== az || shadowAt.current < 0 || t < shadowAt.current || t - shadowAt.current >= SHADOW_EVERY) {
      redrawShadows(gl);
      shadowAt.current = t;
    }
    for (const listener of stage.listeners) listener();
  });

  const map = reach > 11 ? 4096 : 2048;
  return (
    <>
      <hemisphereLight args={[light.hemi[0], light.hemi[1], light.hemi[2]]} />
      <directionalLight key={`${map}-${reach}`} ref={sun} color={light.sun[0]} intensity={light.sun[1]} castShadow shadow-mapSize={[map, map]} shadow-bias={-0.0006} shadow-normalBias={0.03} shadow-radius={3.5}>
        <orthographicCamera attach="shadow-camera" args={[-reach, reach, reach, -reach, -reach, reach * 3 + 20]} />
      </directionalLight>
      <directionalLight ref={fill} color={light.fill[0]} intensity={light.fill[1]} />
      <primitive object={crew.group} />
    </>
  );
}
