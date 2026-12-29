/** The one frame loop of the office: glides the camera, turns the sun with it, moves the crew, then the labels. */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { ELEVATION } from '@/lib/office/view';
import { UNFOCUSED_FRAME_MS } from '@/lib/sceneFrameloop';
import { Crew, type CrewLink, type CrewMember } from './crew';
import { advanceStage, type OfficeStage } from './stage';
import type { Palette } from './styles/types';
import type { TagWord } from './wordTags';

const DISTANCE = 90;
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
  selected: string | null; words: Readonly<Record<TagWord, string>>; motion: number; speed: number; reducedMotion: boolean; pumped: boolean;
}

export default function OfficeLoop(props: OfficeLoopProps) {
  const { stage, members, links, palette, highlight, dark, reach, words, pumped } = props;
  const crew = useMemo(() => new Crew(stage.spots), [stage]);
  const { camera, gl, invalidate } = useThree();
  const sun = useRef<THREE.DirectionalLight>(null);
  const fill = useRef<THREE.DirectionalLight>(null);
  const shadowAt = useRef(-1);
  const light = LIGHT[dark ? 'evening' : 'day'];

  useEffect(() => () => crew.dispose(), [crew]);
  useEffect(() => crew.setPalette(palette, highlight), [crew, palette, highlight]);
  useEffect(() => crew.tags.setWords(words), [crew, words]);
  useEffect(() => { crew.sync(members); crew.setLinks(links); }, [crew, members, links]);
  useEffect(() => { shadowAt.current = -1; }, [members, palette, reach]);
  useEffect(() => {
    if (!pumped) return undefined;
    const timer = setInterval(() => invalidate(), UNFOCUSED_FRAME_MS);
    return () => clearInterval(timer);
  }, [pumped, invalidate]);

  useFrame(({ size, clock }, delta) => {
    const dt = Math.min(delta, 0.12);
    stage.size = size;
    const angle = stage.view.az;
    if (props.reducedMotion) stage.view = stage.target;
    else advanceStage(stage, dt);
    const { x, z, zoom, az } = stage.view;
    const out = Math.cos(ELEVATION) * DISTANCE;
    camera.position.set(x + Math.sin(az) * out, Math.sin(ELEVATION) * DISTANCE, z + Math.cos(az) * out);
    camera.lookAt(x, 0, z);
    if ((camera as THREE.OrthographicCamera).zoom !== zoom) {
      (camera as THREE.OrthographicCamera).zoom = zoom;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
    const from = az - Math.PI / 4;
    if (sun.current) turned(SUN, from, sun.current.position);
    if (fill.current) turned(FILL, from, fill.current.position);
    const t = clock.elapsedTime;
    crew.update({ t, dt, now: performance.now(), az, zoom, width: size.width, height: size.height, motion: props.motion, speed: props.speed, instant: props.reducedMotion, selected: props.selected });
    if (angle !== az || shadowAt.current < 0 || t - shadowAt.current >= SHADOW_EVERY) {
      gl.shadowMap.needsUpdate = true;
      shadowAt.current = t;
    }
    stage.onFrame?.();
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
