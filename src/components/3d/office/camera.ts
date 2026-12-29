/** Puts the 3D view's camera where the office view says: a fixed slant from above, quarter turns, no tilt. */
import type { Camera, OrthographicCamera, WebGLRenderer } from 'three';
import { ELEVATION, type OfficeViewState } from '@/lib/office/view';

const DISTANCE = 90;

export function placeCamera(camera: Camera, { x, z, zoom, az }: OfficeViewState): void {
  const out = Math.cos(ELEVATION) * DISTANCE;
  camera.position.set(x + Math.sin(az) * out, Math.sin(ELEVATION) * DISTANCE, z + Math.cos(az) * out);
  camera.lookAt(x, 0, z);
  const ortho = camera as OrthographicCamera;
  if (ortho.zoom !== zoom) {
    ortho.zoom = zoom;
    ortho.updateProjectionMatrix();
  }
  camera.updateMatrixWorld();
}

/** Shadows are drawn only when asked for. */
export function redrawShadows(gl: WebGLRenderer): void {
  gl.shadowMap.needsUpdate = true;
}
