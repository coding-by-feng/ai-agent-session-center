/** Halloween: a crooked house, bare trees, pumpkins and two shy ghosts. */
import { bareTree } from '../propsNature';
import { bulbs, edgeLines, ghost, pumpkin } from '../propsFestive';
import { planks } from '../textures';
import { BACK, type OfficeStyle } from './types';

const ROOF = '#2c2438';
const EIGHTH = Math.PI / 4;

export const halloween: OfficeStyle = {
  sky: ['#efe6f2', '#140e24'],
  ground: ['#b99a78', '#473a6a'],
  floor: (dark) => (dark ? planks('#4d3f62', '#463a5a', '#352b47') : planks('#cbb091', '#c0a485', '#a3896c')),
  palette: (dark) => (dark
    ? { wall: '#5d4a86', wood: '#8a5b3c', desk: '#3b3157', chair: '#e07a2a', accent: '#e8772b', soft: '#9a7ad6', leaf: '#5a7f4e', leaf2: '#4b6d42', court: '#3a3052' }
    : { wall: '#8a6bbf', wood: '#b57a4c', desk: '#4a3f66', chair: '#ee8534', accent: '#e8772b', soft: '#c7b2ee', ink: '#2c2140', leaf: '#6d935a', leaf2: '#5a804b', court: '#d8c3a6' }),
  edge: (b, dark) => {
    b.at([-4.45, 0, BACK - 0.2], {}, () => {
      b.box([1.7, 1.5, 1.2], [0, 0.75, 0], dark ? '#3b3157' : '#6a5792');
      b.cone(1.3, 0.95, [0, 1.95, 0], ROOF, { seg: 4, r: [0, EIGHTH, 0] });
      b.box([0.6, 2.2, 0.6], [0.95, 1.1, 0.05], dark ? '#453a66' : '#7a66a5');
      b.cone(0.56, 0.85, [0.95, 2.6, 0.05], ROOF, { seg: 4, r: [0, EIGHTH, 0] });
      for (const [x, y, z] of [[-0.45, 1, 0.61], [0.2, 1, 0.61], [0.95, 1.75, 0.36], [0.95, 1.1, 0.36]] as const) b.box([0.24, 0.32, 0.03], [x, y, z], '#ffc24a', { e: dark ? 1.4 : 0.5 });
      b.box([0.36, 0.6, 0.03], [-0.12, 0.3, 0.61], '#e8772b');
    });
    bareTree(b, [-1.7, 0, BACK], 1.3);
    bareTree(b, [4.3, 0, BACK], 1.25);
    bareTree(b, [BACK, 0, 1], 1.3);
    bareTree(b, [BACK, 0, 4.4], 1.1);
    [[-0.4, 1.4], [0.5, 1], [1.5, 1.6], [2.6, 1.15], [3.3, 0.8]].forEach(([x, s], i) => pumpkin(b, [x, 0, BACK], s, i % 2 ? undefined : 0.35));
    [[-2.3, 1.2], [-1.2, 1.5], [-0.2, 1], [2.3, 1.5], [3.2, 1.05]].forEach(([z, s], i) => pumpkin(b, [BACK, 0, z], s, i % 2 ? 1.2 : undefined));
    ghost(b, [2.3, 1.55, BACK + 0.1], 1.25, 0.7);
    ghost(b, [BACK + 0.05, 1.5, 3], 1.15, 0.9);
    edgeLines(b, '#3a2f4a', 17, bulbs(b, ['#ff8a2b', '#b07aff', '#ff8a2b', '#7fe07a'], dark));
    if (dark) b.pool([0, 0.05, 0], 2.3, 0.3, '#b478ff');
  },
  yard: (b, dark) => {
    pumpkin(b, [0.95, 0.03, 0.75], 2.1, EIGHTH);
    pumpkin(b, [1.6, 0.03, 1.2], 1.2);
    pumpkin(b, [0.45, 0.03, 1.5], 1.25, EIGHTH);
    pumpkin(b, [-0.9, 0.03, 1.4], 1.5, 0.6);
    ghost(b, [1.6, 0.6, -0.95], 1.15, EIGHTH);
    if (!dark) return;
    b.pool([1.2, 0.06, 1.05], 1.7, 0.5, '#ff8c32');
    b.pool([-0.8, 0.06, 1.6], 1, 0.4, '#ff8c32');
  },
};
