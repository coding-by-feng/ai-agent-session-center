// @vitest-environment node
// The Cyberdrome scene was replaced by the 3D office on Dec 29 2026. This fails if a part of it comes back.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const SRC = join(ROOT, 'src');
const GONE = [
  'components/3d/CyberdromeScene.tsx', 'components/3d/CyberdromeEnvironment.tsx', 'components/3d/SessionRobot.tsx', 'components/3d/RoomLabels.tsx',
  'components/3d/DoorPosts.tsx', 'components/3d/Plants.tsx', 'components/3d/GroundMarkings.tsx', 'lib/sceneThemes.ts', 'lib/cyberdromeScene.ts',
  'lib/roomGrid.ts', 'stores/cameraStore.ts',
];

/** Where a name of the old scene is still right: this test, a test that the old switch is gone, a word people may say. */
const NAMED = new Set(['src/components/3d/office/oldSceneRemoved.test.ts', 'src/components/3d/SceneOverlay.test.tsx', 'server/voice/lexicon.ts']);
const filesIn = (dir: string) => (readdirSync(join(ROOT, dir), { recursive: true }) as string[])
  .filter((f) => /\.(tsx?|jsx?|css|json|html)$/.test(f)).map((f) => join(dir, f).split('\\').join('/'));

describe('the old 3D scene', () => {
  it('is named nowhere in the app', () => {
    const files = [...filesIn('src'), ...filesIn('server'), ...filesIn('electron').filter((f) => !f.includes('node_modules'))];
    expect(files.length).toBeGreaterThan(1000);
    expect(files.filter((f) => !NAMED.has(f) && /cyberdrome|diorama/i.test(readFileSync(join(ROOT, f), 'utf8')))).toEqual([]);
  });

  it('left no 3D package behind that only it used', () => {
    const { dependencies, devDependencies } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Record<string, Record<string, string>>;
    expect(Object.keys({ ...dependencies, ...devDependencies }).filter((name) => /three-stdlib|react-three\/(?!fiber$)|troika/.test(name))).toEqual([]);
  });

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
