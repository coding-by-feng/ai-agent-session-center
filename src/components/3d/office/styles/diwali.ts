/** Diwali: marigold garlands, rows of oil lamps, a rangoli and, in the evening, fireworks. */
import { pot, times } from '../propsNature';
import { gate } from '../propsBuilt';
import { bulbs, diya, edgeLines, firework, glow, line } from '../propsFestive';
import type { Builder, V3 } from '../builder';
import { checks, rangoli } from '../textures';
import { BACK, QUARTER, type OfficeStyle } from './types';

const garland = (b: Builder) => (i: number, p: V3) => times(4, (k) => b.ball(0.055, [p[0], p[1] - 0.04 - k * 0.085, p[2]], (i + k) % 2 ? '#ff9a1f' : '#ffd02e'));
const LAMPS = [-4.4, -3.5, -2.6, -1.7, 1.7, 2.6, 3.5, 4.4];
/** The rangoli's middle, from the court's. */
const RX = 0.72;
const RZ = 0.95;

export const diwali: OfficeStyle = {
  sky: ['#fdeedd', '#180a26'],
  ground: ['#e7b98d', '#5a2f74'],
  floor: (dark) => (dark ? checks(7, '#5e3568', '#57305f', '#45254d') : checks(7, '#f6dcc0', '#efd0b0', '#dbb38d')),
  palette: (dark) => (dark
    ? { wall: '#8a3f86', wood: '#a96a3a', desk: '#e0a13a', chair: '#c0356a', accent: '#d6337a', soft: '#ffb43d', leaf: '#4f8f5b', leaf2: '#417e4d', court: '#4a2a5a' }
    : { wall: '#f7a83c', wood: '#c57a43', desk: '#fff0d2', chair: '#d6437e', accent: '#d6337a', soft: '#ffc14f', ink: '#5a1f3f', leaf: '#5ca062', leaf2: '#498d50', court: '#fbe7cf' }),
  edge: (b, dark) => {
    const arch = { w: 2.2, h: 2.05, d: 0.22, hole: 0.62, kind: 'arch', c: dark ? '#a24f98' : '#ffd9a0' } as const;
    for (const x of [-3.9, -1.6, 0.7]) {
      gate(b, { ...arch, p: [x, 0, BACK - 0.15] });
      glow(b, 0.06, [x, 2.16, BACK - 0.05], '#ffd27a', 1.6);
    }
    for (const z of [-2.4, -0.1]) gate(b, { ...arch, p: [BACK - 0.15, 0, z], turn: QUARTER });
    line(b, [-4.9, 1.95, BACK + 0.25], [1.7, 1.95, BACK + 0.25], { sag: 0.16, n: 24, drawn: 6.6 }, garland(b));
    line(b, [BACK + 0.25, 1.95, 0.9], [BACK + 0.25, 1.95, -3.4], { sag: 0.16, n: 16, drawn: 4.3 }, garland(b));
    const [pink, amber, orange, yellow, green] = ['#d6337a', '#ffb43d', '#ff9a1f', '#ffd02e', '#5ca062'];
    pot(b, [2.6, 0, BACK], { pot: pink, c: orange, c2: yellow, s: 1.3 });
    pot(b, [3.6, 0, BACK], { pot: amber, c: orange, c2: green, s: 1.1 });
    pot(b, [4.6, 0, BACK], { pot: pink, c: yellow, c2: orange, s: 1.2 });
    pot(b, [BACK, 0, 1.9], { pot: pink, c: orange, c2: yellow, s: 1.25 });
    pot(b, [BACK, 0, 3], { pot: amber, c: green, c2: orange, s: 1.1 });
    pot(b, [BACK, 0, 4.2], { pot: pink, c: yellow, c2: orange, s: 1.25 });
    for (const v of LAMPS) {
      diya(b, [v, 0, 4.93], 1.2);
      diya(b, [4.95, 0, v], 1.2);
    }
    edgeLines(b, '#8d4a32', 21, bulbs(b, ['#ffcf6b', '#ff8a3d', '#ffcf6b', '#ff5fa2'], dark));
    if (!dark) return;
    firework(b, [3.6, 3.5, BACK - 1.2], 0.95, '#ffc14f');
    firework(b, [1.9, 4.05, BACK - 1.6], 0.7, '#ff5fa2');
    b.pool([0, 0.05, 0], 2.1, 0.3);
    for (const v of [-3.5, 0, 3.5]) {
      b.pool([v, 0.03, 4.95], 1.3, 0.35);
      b.pool([4.95, 0.03, v], 1.3, 0.35);
    }
  },
  yard: (b, dark) => {
    b.plane(rangoli(), 2.1, 2.1, [RX, 0.05, RZ], { e: dark ? 0.35 : 0 });
    times(12, (i) => diya(b, [RX + Math.cos((i / 12) * 6.283) * 1.14, 0.03, RZ + Math.sin((i / 12) * 6.283) * 1.14], 1.15));
    if (dark) b.pool([RX, 0.06, RZ], 2.1, 0.5);
  },
};
