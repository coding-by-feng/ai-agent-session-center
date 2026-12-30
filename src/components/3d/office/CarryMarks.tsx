/** While a robot is carried: the room under it lights up and, where a place is left, shows the desk it would get. */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { Place } from '@/lib/office/carry';
import { deskGeometry } from './deskParts';
import type { Palette } from './styles/types';

const FLOOR_Y = 0.075;
const EDGE = 0.09;
/** Inside the walls, which would cover the line. */
const INSET = 0.2;

export default function CarryMarks({ place, palette, color }: { place: Place; palette: Palette; color: string }) {
  const { box, free } = place;
  const shapes = useMemo(() => ({
    plane: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    fill: new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.26, depthWrite: false, toneMapped: false }),
    edge: new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false }),
    ghost: new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.55 }),
  }), [color]);
  const side = free?.side ?? 1;
  const desk = useMemo(() => deskGeometry(palette, side), [palette, side]);
  useEffect(() => () => { for (const s of Object.values(shapes)) s.dispose(); }, [shapes]);
  useEffect(() => () => desk.dispose(), [desk]);

  const [w, d] = [box.w - INSET, box.d - INSET];
  const lines = [[0, -d / 2, w + EDGE, EDGE], [0, d / 2, w + EDGE, EDGE], [-w / 2, 0, EDGE, d], [w / 2, 0, EDGE, d]] as const;
  return (
    <>
      <group position={[box.x, FLOOR_Y, box.z]}>
        <mesh geometry={shapes.plane} material={shapes.fill} scale={[w, 1, d]} renderOrder={5} />
        {lines.map(([x, z, sx, sz], i) => <mesh key={i} geometry={shapes.plane} material={shapes.edge} position={[x, 0.004, z]} scale={[sx, 1, sz]} renderOrder={6} />)}
      </group>
      {free && <mesh geometry={desk} material={shapes.ghost} position={[free.x, 0.03, free.z]} renderOrder={7} />}
    </>
  );
}
