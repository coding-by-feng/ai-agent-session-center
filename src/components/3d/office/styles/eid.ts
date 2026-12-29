/** Ramadan and Eid: arches, a dome and tower, palms, hanging lanterns and stars, tea on a rug. */
import { palm } from '../propsNature';
import { domeHouse, gate, roundTable } from '../propsBuilt';
import { crescent, edgeLines, fanous, star } from '../propsFestive';
import { checks, rug, zellige } from '../textures';
import { BACK, QUARTER, type OfficeStyle } from './types';

const GREEN = '#1f8a7c';
const gold = (dark: boolean) => (dark ? '#e0b34c' : '#d9a93f');

export const eid: OfficeStyle = {
  sky: ['#eaeef7', '#0b1130'],
  ground: ['#c5cfe0', '#2f3f80'],
  floor: (dark) => (dark ? checks(7, '#3a4a80', '#344376', '#293662') : checks(7, '#eceadf', '#e2dfd2', '#cbc7b6')),
  court: zellige,
  palette: (dark) => (dark
    ? { wall: '#4b5fa3', wood: '#9a6d48', desk: '#d8c59a', chair: '#23796f', accent: GREEN, soft: '#e8c469', leaf: '#4f8f6f', leaf2: '#417e60', slab: '#27346a' }
    : { wall: '#fbf6e8', wood: '#b98352', desk: '#f3e6c6', chair: '#2a8f83', accent: GREEN, soft: '#efc967', ink: '#1f3b4a', leaf: '#5ea57d', leaf2: '#4a916b' }),
  edge: (b, dark) => {
    const wall = dark ? '#5a6db0' : '#fffaf0';
    const arch = { w: 2.2, h: 2.1, d: 0.22, hole: 0.64, kind: 'arch', c: wall } as const;
    for (const x of [-1.15, 1.1]) gate(b, { ...arch, p: [x, 0, BACK - 0.15] });
    gate(b, { ...arch, p: [BACK - 0.15, 0, -0.6], turn: QUARTER });
    domeHouse(b, [-4.02, 0, BACK - 0.2], { s: 1.5, wall, dome: GREEN });
    b.at([-5.25, 0, BACK - 0.1], {}, () => {
      b.cyl(0.16, 0.2, 2.7, [0, 1.35, 0], wall);
      b.cyl(0.25, 0.25, 0.1, [0, 2.25, 0], gold(dark));
      b.cone(0.2, 0.5, [0, 2.95, 0], GREEN);
    });
    palm(b, [3.3, 0, BACK], 1.25);
    palm(b, [BACK, 0, 1.5], 1.2);
    palm(b, [BACK, 0, 4.3], 1.3);
    palm(b, [4.75, 0, BACK + 0.1], 1.05);
    edgeLines(b, gold(dark), 7, (i, p) => {
      if (i % 2) star(b, [p[0], p[1] - 0.2, p[2]], 0.17, dark ? 1.3 : 0.35);
      else fanous(b, p, 1.15, i % 4 > 1 ? '#ffb84d' : '#59d0c0');
    });
    if (dark) {
      crescent(b, [2.7, 3.15, BACK - 0.4], 0.55);
      b.pool([0, 0.05, 0], 2.2, 0.34);
      b.pool([-2.5, 0.05, 2.4], 1.7, 0.24);
      b.pool([2.5, 0.05, -2.4], 1.7, 0.24);
    }
  },
  yard: (b, dark) => {
    const x0 = 0.2;
    const z0 = 1.25;
    b.plane(rug('#1f6f66', '#efc967', '#a8433a'), 2.7, 1.3, [x0, 0.05, z0]);
    roundTable(b, [x0, 0.03, z0], 0.42, 0.25, gold(dark), gold(dark));
    b.ball(0.1, [x0 - 0.12, 0.4, z0], '#e9eef5', { s: [1, 1.1, 1] });
    [0.1, 0.24, 0.16].forEach((x, i) => b.ball(0.05, [x0 + x, 0.34, z0 + i * 0.1 - 0.1], '#8a4a2a'));
    b.ball(0.28, [x0 - 0.95, 0.19, z0 + 0.05], '#efc967', { s: [1, 0.55, 1] });
    b.ball(0.28, [x0 + 0.95, 0.19, z0 + 0.05], '#a8433a', { s: [1, 0.55, 1] });
    fanous(b, [1.6, 0.98, -0.95], 2);
    if (dark) b.pool([1.6, 0.06, -0.95], 1.3, 0.55);
  },
};
