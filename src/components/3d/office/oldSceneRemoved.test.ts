// @vitest-environment node
// The Cyberdrome scene was replaced by the 3D office on Dec 29 2026. This fails if a part of it comes back.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');
const GONE = [
  'components/3d/CyberdromeScene.tsx', 'components/3d/CyberdromeEnvironment.tsx', 'components/3d/SessionRobot.tsx', 'components/3d/RoomLabels.tsx',
  'components/3d/DoorPosts.tsx', 'components/3d/Plants.tsx', 'components/3d/GroundMarkings.tsx', 'lib/sceneThemes.ts', 'lib/cyberdromeScene.ts',
  'lib/roomGrid.ts', 'stores/cameraStore.ts',
];

describe('the old 3D scene', () => {
  it('has no files left', () => {
    expect(GONE.filter((file) => existsSync(join(SRC, file)))).toEqual([]);
  });

  it('is imported or mocked nowhere', () => {
    const names = GONE.map((file) => file.replace(/^.*\/|\.tsx?$/g, '')).join('|');
    const path = new RegExp(`['"][^'"\\n]*/(${names})(\\.js)?['"]`);
    const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('oldSceneRemoved.test.ts'));
    expect(files.length).toBeGreaterThan(500);
    expect(files.filter((f) => path.test(readFileSync(join(SRC, f), 'utf8')))).toEqual([]);
  });
});
