/** Lunar New Year: red lanterns, plum blossom, kumquat trees and a dancing dragon. */
import { pot, tree } from '../propsNature';
import { pavilion } from '../propsBuilt';
import { dancingDragon, edgeLines, gift, lantern } from '../propsFestive';
import { checks, planks } from '../textures';
import { BACK, type OfficeStyle } from './types';

const RED = '#c22f28';
const PLUM = { c: '#f58fae', c2: '#fbc3d2', trunk: '#4f3630' };
const KUMQUAT = { c: '#4f8f4f', c2: '#63a45f', dots: '#ff9d1f' };

export const lunar: OfficeStyle = {
  sky: ['#fdeadb', '#200b14'],
  ground: ['#d9a37c', '#6e2f38'],
  floor: (dark) => (dark ? planks('#6e4035', '#663a30', '#4e2b25') : planks('#e4b48c', '#dba87e', '#c48f66')),
  court: (dark) => (dark ? checks(8, '#7a2b2e', '#722729', '#5d1e22') : checks(8, '#f0d9bb', '#e9cfae', '#d6b892')),
  palette: (dark) => (dark
    ? { wall: '#b5302c', wood: '#8d4a32', desk: '#c9973f', chair: '#7d2226', accent: '#d8322b', soft: '#e3b04b', leaf: '#5d9a5b', leaf2: '#4a854b' }
    : { wall: '#d63a30', wood: '#b5673f', desk: '#edc169', chair: '#a92d2a', accent: '#d8322b', soft: '#f0c25a', ink: '#5a1512', leaf: '#63a45f', leaf2: '#4f8f4f' }),
  edge: (b, dark) => {
    tree(b, [-4.6, 0, BACK], { s: 1.45, ...PLUM });
    tree(b, [BACK, 0, 2.6], { s: 1.35, ...PLUM });
    pavilion(b, [-0.1, 0, BACK - 0.15], { s: 1.2, col: RED, roof: dark ? '#2f5a56' : '#3c7a70', tip: '#f0c25a', tiers: 2, base: '#e8d6b8' });
    [2.2, 3.2, 4.2].forEach((x, i) => pot(b, [x, 0, BACK], { pot: RED, s: i === 1 ? 1.35 : 1.1, ...KUMQUAT }));
    [-2.4, -1.2, 0, 1.2].forEach((z, i) => pot(b, [BACK, 0, z], { pot: i % 2 ? '#e3b04b' : RED, s: 1.1, ...KUMQUAT }));
    pot(b, [BACK, 0, 4.4], { pot: '#e3b04b', s: 1.2, ...KUMQUAT });
    edgeLines(b, '#8f2420', 6, (_i, p) => lantern(b, p, { s: 1.35, e: dark ? 1.1 : 0.35 }));
    if (dark) {
      b.pool([0, 0.05, 0], 2.3, 0.32, '#ff7850');
      b.pool([-2.6, 0.05, 2.5], 1.9, 0.25, '#ff7850');
    }
  },
  yard: (b, dark) => {
    dancingDragon(b, [0.35, 0.05, 1.3]);
    gift(b, [1.6, 0.03, -1], 0.36, '#d8322b', '#f0c25a');
    gift(b, [1.25, 0.03, -1.3], 0.26, '#f0c25a', '#d8322b');
    if (dark) b.pool([0, 0.06, 0], 2.4, 0.35, '#ff8c5a');
  },
};
