/** Oaxaca: painted houses, cut-paper flags, cactus and agave. */
import { agave, cactus } from '../propsNature';
import { fountain } from '../propsBuilt';
import { edgeLines } from '../propsFestive';
import { checks, FLAG_COUNT, paperFlag } from '../textures';
import { BACK, type OfficeStyle } from './types';

const CREAM = '#fff4dc';

export const mexico: OfficeStyle = {
  sky: ['#efe0c0', '#1e0128'],
  ground: ['#e8b45e', '#7a4d6c'],
  floor: (dark) => (dark ? checks(7, '#8a4f45', '#7e463d', '#653630') : checks(7, '#e58f63', '#dc8257', '#c26d45')),
  court: (dark) => (dark ? checks(9, '#8d7758', '#80694d', '#6b563d') : checks(9, '#f7dfae', '#f0d398', '#dcb873')),
  palette: (dark) => (dark
    ? { wall: '#a83a6d', wood: '#a8713f', desk: '#2f8a88', chair: '#7a4ec0', accent: '#d9812e', soft: '#f0b84a', leaf: '#4f8f62', leaf2: '#417e54' }
    : { wall: '#ea4f8c', wood: '#d08a4a', desk: '#2bb0a6', chair: '#7a55d6', accent: '#f08a2c', soft: '#ffd05a', ink: '#4a1a3a', leaf: '#4f9c66', leaf2: '#3f8957' }),
  edge: (b) => {
    for (const [c, x, h] of [['#f4a62a', -4.5, 1.7], ['#22a99f', -2.7, 1.35], ['#7a55d6', -0.95, 1.6]] as const) b.at([x, 0, BACK - 0.2], {}, () => {
      b.box([1.65, h, 1], [0, h / 2, 0], c);
      b.box([1.75, 0.1, 1.1], [0, h, 0], CREAM);
      b.box([0.36, 0.66, 0.04], [-0.35, 0.33, 0.51], CREAM);
      b.box([0.34, 0.34, 0.04], [0.35, 0.75, 0.51], CREAM);
    });
    for (const [c, z, h] of [['#ff7a4d', -2.3, 1.5], ['#3aa0e8', -0.55, 1.2]] as const) b.at([BACK - 0.2, 0, z], {}, () => {
      b.box([1, h, 1.6], [0, h / 2, 0], c);
      b.box([1.1, 0.1, 1.7], [0, h, 0], CREAM);
      b.box([0.04, 0.62, 0.36], [0.51, 0.31, 0.3], CREAM);
    });
    cactus(b, [1.1, 0, BACK], 1.4);
    agave(b, [2.1, 0, BACK + 0.05], 1.25);
    cactus(b, [3.2, 0, BACK], 1.15, '#ffc83d');
    agave(b, [4.3, 0, BACK], 1.2);
    cactus(b, [BACK, 0, 1.35], 1.25, '#ffc83d');
    agave(b, [BACK, 0, 2.5], 1.2);
    cactus(b, [BACK, 0, 3.7], 1.4);
    agave(b, [BACK, 0, 4.8], 1.05);
    const flags = Array.from({ length: FLAG_COUNT }, (_, i) => paperFlag(i));
    edgeLines(b, '#8a5a3a', 11, (i, p, turn) => b.plane(flags[i % FLAG_COUNT], 0.42, 0.42, [p[0], p[1] - 0.21, p[2]], { r: [0, turn, 0], both: true, e: 0.25 }));
  },
  yard: (b) => {
    fountain(b, [0.95, 0.03, 1], 0.95, '#f3e0b8', '#ea4f8c');
    cactus(b, [-1, 0.03, 1.4], 0.95);
  },
};
