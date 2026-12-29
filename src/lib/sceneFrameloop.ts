/**
 * Render-loop policy for the 3D office.
 *
 * React-three-fiber's default `frameloop="always"` draws every frame whether or
 * not anyone can see it — and Electron ships with `MacWebContentsOcclusion` disabled, so burying the window behind
 * another app does NOT pause rAF the way it would in a browser tab. A dashboard
 * left open in the background therefore rendered a full 3D scene forever.
 *
 * Policy:
 *   hidden (minimised / occluded / another Space) → `never`  — stop entirely
 *   behind an open session, which covers LIVE     → `never`
 *   visible but unfocused                        → `demand` — pumped at UNFOCUSED_FPS
 *   visible and focused                          → `always` — full 60 fps
 *
 * `demand` is not "frozen": each pumped `invalidate()` renders one frame, and
 * `useFrame` receives the real elapsed delta, so animation still advances — just
 * coarser. The robots type, wave and breathe all the time, so a plain `demand`
 * with no pump (the usual "only render on state change" recipe) would freeze
 * them mid-move.
 *
 * Dependency-free by design: imported by DOM-layer code, so it must never pull
 * in Three.js (see the "never import a Three.js-touching module from 2D code"
 * invariant in CLAUDE.md).
 */

type FrameloopMode = 'always' | 'demand' | 'never';

/** Frame rate pumped while the window is visible but not focused. */
export const UNFOCUSED_FPS = 10;

/** Interval between pumped frames, in ms. */
export const UNFOCUSED_FRAME_MS = Math.round(1000 / UNFOCUSED_FPS);

export function resolveFrameloop(visible: boolean, focused: boolean, covered = false): FrameloopMode {
  if (!visible || covered) return 'never';
  return focused ? 'always' : 'demand';
}
