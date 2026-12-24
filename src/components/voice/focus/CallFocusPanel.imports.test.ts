// The 3D view stays its own chunk (Dec 24 2026, code review): CallFocusPanel imported `canUseWebGL` from CallFocus3D
// as well as lazy()-loading it, so Vite folded the whole Three.js scene into the panel's chunk (and warned). The WebGL
// probe lives in its own tiny module; only lazy() names CallFocus3D.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = readFileSync(resolve(process.cwd(), 'src/components/voice/focus/CallFocusPanel.tsx'), 'utf8');

describe('CallFocusPanel imports', () => {
  it('never imports CallFocus3D statically, only through lazy()', () => {
    expect(src).not.toMatch(/^import[^;]*from '\.\/CallFocus3D';/m);
    expect(src).toMatch(/lazy\(\(\) => import\('\.\/CallFocus3D'\)\)/);
  });
});
