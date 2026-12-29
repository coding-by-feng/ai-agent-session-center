/** Kyoto: cherry trees, bamboo, a gate, straw-mat floors and a raked garden. */
import { bamboo, bush, times, tree } from '../propsNature';
import { bridge, stoneLantern } from '../propsBuilt';
import { raked, tatami } from '../textures';
import { BACK, QUARTER, type OfficeStyle } from './types';

const BLOSSOM = { c2: '#fbdbe4', trunk: '#5a4038' };
const RED = '#d2452f';

export const japan: OfficeStyle = {
  sky: ['#f3ecdf', '#141b20'],
  ground: ['#a9b98e', '#4c6350'],
  floor: tatami,
  court: raked,
  palette: (dark) => (dark
    ? { wall: '#4a3a30', wood: '#8a5f42', desk: '#6d4c37', chair: '#7a3b3f', accent: '#b0413a', soft: '#c98f86', pot: '#59606a', leaf: '#55815d', leaf2: '#466e50' }
    : { wall: '#8b5e3f', wood: '#c6935f', desk: '#a5734b', chair: '#a34a4a', accent: '#c2453c', soft: '#f0c3bd', ink: '#2c2a20', pot: '#7d858c', leaf: '#6a9c62', leaf2: '#568751' }),
  edge: (b, dark) => {
    tree(b, [-4.6, 0, BACK], { s: 1.55, c: '#f7bfd0', ...BLOSSOM });
    tree(b, [BACK - 0.05, 0, 2.2], { s: 1.45, c: '#f4b1c6', ...BLOSSOM });
    bamboo(b, [-0.1, 0, BACK], 9, 1.1);
    bamboo(b, [BACK, 0, -1], 8, 1.05);
    b.at([3.4, 0, BACK - 0.05], {}, () => {
      for (const x of [-0.72, 0.72]) b.cyl(0.085, 0.1, 1.9, [x, 0.95, 0], RED);
      b.box([2.15, 0.16, 0.2], [0, 1.93, 0], RED);
      b.box([2.3, 0.07, 0.25], [0, 2.04, 0], '#2c2a2e');
      b.box([1.75, 0.1, 0.13], [0, 1.52, 0], RED);
    });
    stoneLantern(b, [1.75, 0, BACK + 0.05], 1.15, dark);
    b.at([BACK, 0, 4.85], { r: [0, QUARTER, 0] }, () => {
      times(19, (i) => b.cyl(0.045, 0.045, 0.62, [i * 0.1, 0.31, 0], i % 2 ? '#c9a868' : '#bb985a', { seg: 8 }));
      for (const y of [0.18, 0.46]) b.box([1.9, 0.04, 0.12], [0.9, y, 0], '#5a4632');
    });
    if (dark) b.pool([1.75, 0.02, BACK + 0.3], 1.1, 0.55);
  },
  yard: (b, dark) => {
    b.rock([-0.88, 0.1, 0.93], 1.1, dark ? '#6a727c' : '#8b9096');
    b.rock([-0.5, 0.06, 1.1], 0.62, dark ? '#7a828b' : '#a2a6a9');
    stoneLantern(b, [1.55, 0.02, -1], 1.05, dark);
    bush(b, [1.45, 0.02, 1.45], dark ? '#4c7a57' : '#6fa365', dark ? '#41694b' : '#5d9157', 1.1);
    bridge(b, [0.35, 0.03, 1.5], 0.06, '#c9402f', 0.72);
    if (dark) b.pool([1.55, 0.05, -1], 1.2, 0.55);
  },
};
