/** Suzhou: a two-roofed pavilion, a moon gate, bamboo, and a pond with a bridge. */
import { bamboo, bush, koi, pond, tree } from '../propsNature';
import { bridge, gate, pavilion } from '../propsBuilt';
import { checks } from '../textures';
import { BACK, type OfficeStyle } from './types';

export const china: OfficeStyle = {
  sky: ['#e9eee6', '#121c1e'],
  ground: ['#b9c2b2', '#4a5f57'],
  cap: ['#3d454a', '#23292d'],
  floor: (dark) => (dark ? checks(8, '#56635f', '#4e5a57', '#3c4846') : checks(8, '#d5d8cf', '#cbd0c6', '#b5bcb0')),
  palette: (dark) => (dark
    ? { wall: '#cfd3cc', wood: '#7a4a35', desk: '#5f382a', chair: '#5f382a', accent: '#8d2f28', soft: '#8fb0a2', leaf: '#4e8463', leaf2: '#407255' }
    : { wall: '#fbfaf5', wood: '#a4593c', desk: '#7c4030', chair: '#8f4a36', accent: '#a63a2c', soft: '#a9cdbd', ink: '#232a28', leaf: '#5d9a6e', leaf2: '#4a865c' }),
  edge: (b, dark) => {
    pavilion(b, [-4.55, 0, BACK - 0.1], { s: 1.2, col: '#a63a2c', roof: dark ? '#39464b' : '#4b5a5f', tip: '#d8a942', tiers: 2 });
    gate(b, { w: 2.5, h: 1.75, d: 0.14, hole: 0.72, kind: 'round', p: [1.2, 0, BACK - 0.05], c: dark ? '#d8dbd4' : '#fdfcf7' });
    b.box([2.65, 0.1, 0.34], [1.2, 1.8, BACK + 0.02], dark ? '#23292d' : '#3d454a');
    bamboo(b, [3.4, 0, BACK], 9, 1.12);
    bamboo(b, [-1.2, 0, BACK - 0.05], 8, 1.05);
    tree(b, [BACK - 0.05, 0, 0.2], { s: 1.35, c: dark ? '#4e8463' : '#6fa86f', c2: dark ? '#5d9572' : '#8abb7d', trunk: '#6a4b3b' });
    b.rock([BACK + 0.05, 0.3, 2.35], 2.1, dark ? '#77828a' : '#aab1b3', 1.25);
    b.rock([BACK, 0.2, 3.1], 1.5, dark ? '#687279' : '#949c9f', 1);
    bamboo(b, [BACK, 0, 4.5], 7, 0.95);
  },
  yard: (b, dark) => {
    pond(b, [0.35, 0.02, 1.22], 3, 1.35, dark ? '#2f6872' : '#74bcc0', dark ? '#59645f' : '#c9ccc2');
    bridge(b, [0.2, 0.04, 1.22], 1.25, '#b23a2b', 0.8);
    [[1.05, 1, 0.4], [1.35, 1.35, 2], [-0.65, 1.3, 1]].forEach(([x, z, turn], i) => koi(b, [x, 0.1, z], i % 2 ? '#f4a83a' : '#f2683c', turn));
    for (const [x, z] of [[-0.75, 0.95], [1.55, 1.05], [0.95, 1.65]]) {
      b.cyl(0.15, 0.15, 0.02, [x, 0.085, z], '#5d9a5b');
      b.ball(0.07, [x, 0.14, z], '#f7a8c0', { s: [1, 0.8, 1] });
    }
    bush(b, [1.6, 0.02, -0.95], '#5d9a6e', '#f08fae', 1.05);
  },
};
