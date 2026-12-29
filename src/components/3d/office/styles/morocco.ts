/** Marrakech: horseshoe arches, palms, star tiles and a fountain. */
import { palm, pot } from '../propsNature';
import { fountain, gate } from '../propsBuilt';
import { checks, rug, zellige } from '../textures';
import { BACK, QUARTER, type OfficeStyle } from './types';

export const morocco: OfficeStyle = {
  sky: ['#fbe6cd', '#23141a'],
  ground: ['#dba06c', '#8a5a42'],
  floor: (dark) => (dark ? checks(7, '#8d5b43', '#7f503b', '#69412f') : checks(7, '#e2a878', '#d99a69', '#c4865a')),
  court: zellige,
  palette: (dark) => (dark
    ? { wall: '#b06a48', wood: '#8a5a3a', desk: '#c7a071', chair: '#2f6d78', accent: '#2f8c93', soft: '#e0b257', pot: '#2c5f8c', leaf: '#5c9160', leaf2: '#4a7f50' }
    : { wall: '#e8895c', wood: '#a86b40', desk: '#f0d3a4', chair: '#2c7f8a', accent: '#1f8a90', soft: '#f2c55f', ink: '#4a2415', pot: '#2a69a8', leaf: '#5fa062', leaf2: '#4b8c51' }),
  edge: (b, dark) => {
    const arch = { w: 2, h: 2.05, d: 0.2, hole: 0.58, kind: 'horse', c: dark ? '#b06a48' : '#ec9467' } as const;
    palm(b, [-4.7, 0, BACK - 0.05], 1.35);
    palm(b, [BACK - 0.05, 0, 4.2], 1.2);
    palm(b, [4.6, 0, BACK - 0.05], 1.15);
    for (const x of [-1.8, 0.25, 2.3]) gate(b, { ...arch, p: [x, 0, BACK - 0.15] });
    for (const z of [-1.3, 0.75]) gate(b, { ...arch, p: [BACK - 0.15, 0, z], turn: QUARTER });
    pot(b, [BACK, 0, 2.5], { pot: '#2a69a8', c: '#5fa062', c2: '#4b8c51', dots: '#ff9d2e', s: 1.25 });
    pot(b, [-3.3, 0, BACK], { pot: '#1f8a90', c: '#e0508f', c2: '#5fa062', s: 1.15 });
    pot(b, [3.6, 0, BACK], { pot: '#2a69a8', c: '#5fa062', c2: '#e0508f', s: 1.05 });
  },
  yard: (b, dark) => {
    fountain(b, [1.05, 0.03, 1.05], 0.95, '#2a8f97', '#f3e4c4');
    b.plane(rug('#b4362c', '#f3c15b', '#1f6f78'), 1.7, 1.05, [-0.75, 0.05, 1.25]);
    b.ball(0.25, [-1.25, 0.19, 1.13], '#f2a93b', { s: [1, 0.6, 1] });
    b.ball(0.25, [-0.4, 0.19, 1.35], '#1f8a90', { s: [1, 0.6, 1] });
    if (dark) b.pool([0, 0.06, 0], 2.4, 0.4);
  },
};
