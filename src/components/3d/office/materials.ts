/** The office's shared materials: one of each for the whole app, never one per robot or per thing. */
import * as THREE from 'three';

export const solidMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
export const litMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
/** Pools of lamplight: added onto the floor under them. */
export const poolMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -6 });
/** Painted corner shading: black, as strong as each corner's alpha says. */
export const shadeMaterial = new THREE.MeshBasicMaterial({ color: '#0b1020', vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });

/** The matte material with a share of the robot's own colour per corner: `aTint` 1 is all robot, 0 the part's own paint. */
export function createTintMaterial(): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `attribute float aTint;\n${shader.vertexShader}`.replace(
      '#include <color_vertex>',
      `#include <color_vertex>
      #ifdef USE_INSTANCING_COLOR
        vColor.rgb = mix(color.rgb, color.rgb * instanceColor.rgb, aTint);
      #endif`,
    );
  };
  return material;
}
export const tintMaterial = createTintMaterial();
/** Eyes and screens: flat colour per robot, not dimmed by the light. */
export const moodMaterial = new THREE.MeshBasicMaterial({ toneMapped: false });

const SHARED = [solidMaterial, litMaterial, poolMaterial, shadeMaterial, tintMaterial, moodMaterial];
/** Lets go of the graphics card's copies when an office closes; without it each closed office's renderer stays in memory.
 *  The materials stay usable: an office still open makes its copies again in its next frame. */
export function releaseMaterials(): void {
  for (const material of SHARED) material.dispose();
}
