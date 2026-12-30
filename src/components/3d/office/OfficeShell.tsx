/** Draws the still part of the office: the shell, the decoration behind it and in the garden, shading and names. */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { OfficeLayout } from '@/lib/office/layout';
import { azimuthOf } from '@/lib/office/view';
import type { Baked } from './builder';
import { floorNames } from './floorNames';
import { litMaterial, poolMaterial, shadeMaterial, solidMaterial } from './materials';
import { bakeEdge, bakeShell, bakeYard, shadeGeometry } from './shell';
import { useSteady } from './useSteady';
import type { OfficeStage } from './stage';
import { edgePlacement, paletteOf, type OfficeStyle } from './styles/types';

/** Something built in a memo is let go of when it is replaced. */
function useDisposed(thing: { dispose: () => void } | null): void {
  useEffect(() => () => thing?.dispose(), [thing]);
}

function BakedThings({ baked }: { baked: Baked }) {
  return (
    <>
      {baked.solid && <mesh geometry={baked.solid} material={solidMaterial} castShadow receiveShadow />}
      {baked.lit && <mesh geometry={baked.lit} material={litMaterial} />}
      {baked.pictures.map(({ texture, geometry, glow, both, flat }) => (
        <mesh key={texture.uuid} geometry={geometry} receiveShadow={flat}>
          <meshLambertMaterial
            map={texture} transparent alphaTest={0.02} emissive="#ffffff" emissiveMap={texture} emissiveIntensity={glow}
            side={both ? THREE.DoubleSide : THREE.FrontSide} depthWrite={!flat} polygonOffset={flat} polygonOffsetFactor={-2}
          />
        </mesh>
      ))}
      {baked.pools && <mesh geometry={baked.pools} material={poolMaterial} renderOrder={3} />}
    </>
  );
}

interface OfficeShellProps { layout: OfficeLayout; style: OfficeStyle; dark: boolean; turns: number; stage: OfficeStage }

export default function OfficeShell({ layout: seated, style, dark, turns, stage }: OfficeShellProps) {
  // Sessions change seats all the time; the floors, walls and names stay as they are until one of those moves.
  const layout = useSteady<OfficeLayout>({ ...seated, desks: [], signs: [], free: [], hidden: 0 });
  const named = useSteady<OfficeLayout>({ ...seated, desks: [], free: [], hidden: 0 });
  const edgeRef = useRef<THREE.Group>(null);
  const palette = useMemo(() => paletteOf(style, dark), [style, dark]);
  const quarter = ((turns % 4) + 4) % 4;
  // Seen from the side, the office's width and depth change places for whatever stands behind it.
  const [halfX, halfZ] = quarter % 2 ? [layout.half[1], layout.half[0]] : layout.half;
  const shell = useMemo(() => bakeShell(layout, style, palette, dark, quarter), [layout, style, palette, dark, quarter]);
  const edge = useMemo(() => bakeEdge(halfX, halfZ, style, dark, edgePlacement(halfX, halfZ)), [halfX, halfZ, style, dark]);
  const yard = useMemo(() => bakeYard(style, dark), [style, dark]);
  const shade = useMemo(() => shadeGeometry(layout, dark), [layout, dark]);
  const names = useMemo(() => floorNames(named, palette.ink, quarter), [named, palette.ink, quarter]);
  useDisposed(shell);
  useDisposed(edge);
  useDisposed(yard);
  useDisposed(shade);
  useDisposed(names);

  useFrame(() => {
    if (edgeRef.current) edgeRef.current.rotation.y = stage.view.az - azimuthOf(0);
  });

  return (
    <>
      <BakedThings baked={shell} />
      <group ref={edgeRef}><BakedThings baked={edge} /></group>
      <group position={[layout.garden.x, 0, layout.garden.z]}><BakedThings baked={yard} /></group>
      <mesh geometry={shade} material={shadeMaterial} renderOrder={1} />
      {names && (
        <mesh geometry={names.geometry} renderOrder={2}>
          <meshBasicMaterial map={names.texture} transparent opacity={0.8} depthWrite={false} polygonOffset polygonOffsetFactor={-5} />
        </mesh>
      )}
    </>
  );
}
