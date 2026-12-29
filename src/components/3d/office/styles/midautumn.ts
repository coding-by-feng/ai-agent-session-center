/** Mid-Autumn: golden trees, lanterns, rabbits, mooncakes and a full moon in the evening. */
import { bamboo, bush, rabbit, tree } from '../propsNature';
import { pavilion, roundTable } from '../propsBuilt';
import { edgeLines, glow, lantern } from '../propsFestive';
import { checks, planks } from '../textures';
import { BACK, type OfficeStyle } from './types';

const LANTERNS = ['#ffb347', '#ff7f50', '#ffd86b'];
const CAP = '#8a5a3a';

export const midautumn: OfficeStyle = {
  sky: ['#f1f0e2', '#0c1626'],
  ground: ['#b8c4a8', '#34507a'],
  floor: (dark) => (dark ? planks('#5b4a52', '#54444c', '#40343c') : planks('#dcbf96', '#d3b489', '#bb9a6e')),
  court: (dark) => (dark ? checks(8, '#3f5168', '#394a61', '#2d3c52') : checks(8, '#dfe0d0', '#d5d7c6', '#bfc3b0')),
  palette: (dark) => (dark
    ? { wall: '#5f7191', wood: '#9a6e4a', desk: '#c9a56c', chair: '#a34f3a', accent: '#c9743a', soft: '#f0cf7a', leaf: '#4c7f66', leaf2: '#3f6e57' }
    : { wall: '#fbf5e4', wood: '#b88350', desk: '#e9cf9c', chair: '#c2643f', accent: '#cf7a35', soft: '#f3d27c', ink: '#3b2c1c', leaf: '#669c6c', leaf2: '#52895a' }),
  edge: (b, dark) => {
    const amber = dark ? '#e09a2f' : '#f2b13a';
    const gold = { c: amber, c2: dark ? '#c97a2a' : '#f7c95c', trunk: '#5f4636' };
    if (dark) glow(b, 0.92, [0.4, 3.1, BACK - 1.2], '#ffe9b0', 0.9);
    pavilion(b, [-4.55, 0, BACK - 0.15], { s: 1.3, col: dark ? '#8d3f30' : '#a94a35', roof: dark ? '#2b4a5a' : '#46707a', tip: '#f0cf7a' });
    tree(b, [-2.2, 0, BACK], { ...gold, s: 1.35, c2: dark ? '#4c7f66' : '#669c6c' });
    tree(b, [2.7, 0, BACK], { ...gold, s: 1.45 });
    tree(b, [BACK, 0, 0.3], { ...gold, s: 1.35 });
    bush(b, [4.4, 0, BACK], '#669c6c', '#f2b13a', 1.4);
    bush(b, [BACK, 0, 2.1], '#669c6c', '#f2b13a', 1.4);
    bamboo(b, [BACK, 0, 3.7], 8);
    bamboo(b, [0.35, 0, BACK], 7, 0.95);
    edgeLines(b, '#7a553a', 6, (i, p) => lantern(b, p, { s: 1.25, c: LANTERNS[i % 3], e: dark ? 1.2 : 0.4, cap: CAP }));
    if (!dark) return;
    b.pool([0, 0.05, 0], 2.3, 0.38);
    b.pool([-2.5, 0.05, 2.5], 1.8, 0.25);
    b.pool([2.5, 0.05, -2.5], 1.8, 0.25);
  },
  yard: (b, dark) => {
    const wood = dark ? '#7a4a35' : '#a4593c';
    rabbit(b, [1.35, 0.03, 0.6], -0.6, 1.25);
    rabbit(b, [-1, 0.03, 1.35], -0.2, 1.05);
    roundTable(b, [0.35, 0, 1.4], 0.5, 0.34, wood, wood);
    for (const [x, z] of [[-0.2, -0.1], [0.05, 0.14], [0.2, -0.12]]) b.cyl(0.115, 0.12, 0.08, [0.35 + x, 0.41, 1.4 + z], '#d08a3c', { seg: 14 });
    b.ball(0.09, [0.2, 0.44, 1.55], '#e9eef5');
    lantern(b, [1.65, 0.62, -0.95], { s: 1.35, c: '#ffb347', e: dark ? 1.2 : 0.4, cap: CAP });
    if (dark) b.pool([1.65, 0.06, -0.95], 1.2, 0.55);
  },
};
