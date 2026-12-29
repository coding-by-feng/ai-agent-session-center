/** Aotearoa: hills, snow peaks, sheep and red-flowering trees. The land and its trees only. */
import { bush, sheep, times, tree } from '../propsNature';
import { halfBall } from '../propsBuilt';
import { planks } from '../textures';
import { BACK, type OfficeStyle } from './types';

const hills = (dark: boolean) => (dark ? ['#2f6145', '#3a7050', '#285640'] : ['#79b358', '#8fc569', '#6aa64f']);
const SNOW = '#f6fafc';

export const aotearoa: OfficeStyle = {
  sky: ['#d9eef6', '#0f1f2b'],
  ground: ['#8fbf6d', '#3d6b4f'],
  floor: (dark) => (dark ? planks('#7a5f46', '#725840', '#5a4431') : planks('#e0bd8d', '#d8b381', '#c39d6b')),
  court: null,
  palette: (dark) => (dark
    ? { wall: '#7d8f86', wood: '#a37a55', desk: '#d9d3c4', chair: '#4d7c86', accent: '#2f7f8c', soft: '#8fc3bb', leaf: '#4c8a58', leaf2: '#3f774b', court: '#3d6a4b' }
    : { wall: '#fdfbf4', wood: '#c99a68', desk: '#f3ede0', chair: '#4a8b98', accent: '#26808e', soft: '#9ed0c8', ink: '#23331f', leaf: '#4f9c5b', leaf2: '#3f8a4d', court: '#9fcb7a' }),
  edge: (b, dark) => {
    const [h0, h1, h2] = hills(dark);
    halfBall(b, [-4.6, -0.05, BACK - 0.35], [1.5, 1.35, 1.35], h0);
    halfBall(b, [-2.3, -0.05, BACK - 0.5], [1.7, 0.95, 1.53], h1);
    halfBall(b, [BACK - 0.45, -0.05, -2.4], [1.5, 0.95, 1.35], h1);
    halfBall(b, [BACK - 0.35, -0.05, 0.1], [1.3, 0.75, 1.17], h2);
    const peak = (x: number, z: number, r: number, h: number, y: number, c: string, snow: readonly [number, number, number]) => {
      b.cone(r, h, [x, y, z], c, { seg: 7 });
      b.cone(snow[0], snow[1], [x, snow[2], z], SNOW, { seg: 7 });
    };
    peak(1.5, BACK - 0.7, 1.55, 2, 0.95, dark ? '#50657a' : '#7d93a6', [0.73, 0.94, 1.51]);
    peak(3.2, BACK - 0.55, 1.15, 1.4, 0.66, dark ? '#5a7084' : '#90a5b6', [0.5, 0.61, 1.08]);
    sheep(b, [-2.6, 0.82, BACK - 0.05], 0.5, 0.85);
    sheep(b, [-1.75, 0.72, BACK + 0.15], -0.6, 0.8);
    sheep(b, [BACK + 0.1, 0.78, -2.1], -1.2, 0.85);
    const red = { c: dark ? '#b53442' : '#d8404c', c2: dark ? '#3f774b' : '#4f8f55', trunk: '#6b5142' };
    tree(b, [4.85, 0, BACK + 0.05], { s: 1.2, ...red });
    tree(b, [BACK, 0, 2.4], { s: 1.35, n: 13, ...red });
    bush(b, [BACK, 0, 3.9], h0, h2, 1.3);
    bush(b, [BACK + 0.05, 0, 4.9], h2, h1, 1.1);
  },
  yard: (b, dark) => {
    const [h0] = hills(dark);
    const wood = dark ? '#a58a6b' : '#d9bd95';
    sheep(b, [1.05, 0.03, 0.55], -0.7, 1.25);
    sheep(b, [-0.45, 0.03, 1.3], -0.2, 1.3);
    sheep(b, [0.7, 0.03, 1.5], 2.7, 1.1);
    times(5, (i) => b.box([0.08, 0.42, 0.08], [-1.6 + i * 0.8, 0.21, 1.95], wood));
    for (const y of [0.16, 0.33]) b.box([3.4, 0.05, 0.05], [0, y, 1.95], wood);
    bush(b, [1.6, 0.02, -0.9], h0, '#f3f7ea');
  },
};
