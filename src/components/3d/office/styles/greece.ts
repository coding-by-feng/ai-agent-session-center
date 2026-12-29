/** Aegean: white houses, blue domes, a windmill and the sea all round. */
import { pot, times, tree } from '../propsNature';
import { domeHouse, parasol } from '../propsBuilt';
import { checks } from '../textures';
import { BACK, QUARTER, type OfficeStyle } from './types';

const paint = (dark: boolean) => (dark ? { white: '#c9d5e4', blue: '#2f63a6' } : { white: '#ffffff', blue: '#2b6cc4' });

export const greece: OfficeStyle = {
  sky: ['#dff1f8', '#0b2036'],
  ground: ['#7cc3de', '#2a6690'],
  floor: (dark) => (dark ? checks(6, '#7f90a5', '#76879c', '#64748a') : checks(6, '#f3f1ea', '#e9e7df', '#d6d3c8')),
  palette: (dark) => (dark
    ? { wall: '#c3d0e0', wood: '#4f7fb8', desk: '#c3d0e0', chair: '#3568a8', accent: '#3a74b8', soft: '#8db9e6', pot: '#b86a48', leaf: '#5c8f78', leaf2: '#4b7d67', slab: '#a9b8c9' }
    : { wall: '#ffffff', wood: '#3f7fcc', desk: '#fbfaf6', chair: '#2f6fc0', accent: '#2766b8', soft: '#a5cdf2', ink: '#143a66', pot: '#d2764b', leaf: '#6fa07c', leaf2: '#5a8c69', slab: '#f4f1e8' }),
  edge: (b, dark) => {
    const { white, blue } = paint(dark);
    domeHouse(b, [-4.3, 0, BACK - 0.15], { s: 1.35, wall: white, dome: blue });
    b.at([-2.45, 0, BACK - 0.15], {}, () => {
      b.box([1.4, 1.05, 1.2], [0, 0.52, 0], white);
      b.box([0.32, 0.6, 0.04], [-0.05, 0.3, 0.62], blue);
      b.box([1.1, 0.6, 0.9], [-0.15, 1.3, -0.1], white);
    });
    domeHouse(b, [BACK - 0.15, 0, -1.5], { s: 1.05, wall: white, dome: blue, turn: QUARTER });
    b.at([BACK - 0.15, 0, 0.15], {}, () => {
      b.box([1.1, 0.8, 1.3], [0, 0.4, 0], white);
      b.box([0.04, 0.5, 0.3], [0.57, 0.25, -0.05], blue);
    });
    b.at([2, 0, BACK - 0.1], {}, () => {
      b.cyl(0.42, 0.52, 1.35, [0, 0.67, 0], white);
      b.cone(0.52, 0.5, [0, 1.6, 0], blue);
      times(4, (i) => b.at([0, 1.18, 0.6], { r: [0, 0, (i * Math.PI) / 2 + 0.4] }, () => {
        b.box([0.05, 0.95, 0.03], [0, 0.48, 0], '#8a6a4a');
        b.box([0.26, 0.62, 0.02], [0.14, 0.6, 0], '#fffaf0');
      }));
    });
    tree(b, [4.4, 0, BACK], { s: 1.15, c: dark ? '#7d9b80' : '#9ab889', c2: dark ? '#6b8a70' : '#86a878', trunk: '#7c6650' });
    tree(b, [BACK, 0, 2.3], { s: 1.15, c: '#d6408f', c2: '#e868a8', trunk: '#7c6650' });
    pot(b, [0.3, 0, BACK], { c: '#d6408f', c2: '#5a8c69', s: 1.15 });
    pot(b, [BACK, 0, 3.9], { c: '#5a8c69', c2: '#d6408f', s: 1.1 });
    pot(b, [BACK, 0, 4.75], { c: '#5a8c69', c2: '#6fa07c', dots: '#ffd23e', s: 1.1 });
  },
  yard: (b, dark) => {
    const { white, blue } = paint(dark);
    parasol(b, [-0.2, 0.03, 1.4], 0.8, blue, white);
    pot(b, [1.45, 0.03, 1.45], { c: '#d6408f', c2: '#e868a8', s: 1.2 });
    pot(b, [1.65, 0.03, -1], { c: '#6fa07c', c2: '#5a8c69', dots: '#ffd23e', s: 1.15 });
  },
};
