// webgl.ts — can this page draw WebGL? Asked once (Dec 24 2026). Its own module so the focus panel can ask without
// importing CallFocus3D, which stays a lazy chunk with Three.js.
let webglOnce: boolean | null = null;

export function canUseWebGL(): boolean {
  if (webglOnce !== null) return webglOnce;
  try {
    const canvas = document.createElement('canvas');
    webglOnce = !!(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
  } catch {
    webglOnce = false;
  }
  return webglOnce;
}
