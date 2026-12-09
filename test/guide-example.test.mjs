import assert from 'node:assert/strict';
import test from 'node:test';

import { pickGuideExample } from '../src/lib/archive/guideExample.mjs';

const at = (id, col, row, snapshot = {}) => ({ id, field: { col, row }, attentionSnapshot: snapshot });
const grid = { cols: 41, rows: 21, machineScale: 3 };

test('the guide example is the tile showing the most visual channels', () => {
  const records = [
    at('plain-center', 20, 10),
    at('human-only', 0, 0, { runtimeScore: 2 }),
    at('both-far', 40, 20, { runtimeScore: 1, machineAgents: 1 }),
  ];
  assert.equal(pickGuideExample(records, grid), 'both-far');
});

test('ties go to the tile nearest the centre, not to volume of attention', () => {
  const records = [
    at('heavily-read-edge', 0, 0, { runtimeScore: 50, machineAgents: 3 }),
    at('lightly-read-center', 21, 10, { runtimeScore: 0.1, machineAgents: 1 }),
  ];
  assert.equal(pickGuideExample(records, grid), 'lightly-read-center');
});

test('no attention anywhere still yields a tile; empty field yields null', () => {
  assert.equal(pickGuideExample([at('b', 3, 3), at('a', 20, 10)], grid), 'a');
  assert.equal(pickGuideExample([], grid), null);
});

test('region place names sit at footprint centres and anchor to side edges', async () => {
  const { regionPlaceNames } = await import('../src/lib/archive/pageViewModel.mjs');
  const rect = (minCol, maxCol, minRow, maxRow) => ({ footprint: { rect: { minCol, maxCol, minRow, maxRow } } });
  const names = regionPlaceNames([
    { id: 'a', tag: '뚜벅뚜벅', ...rect(9, 13, 0, 2) },
    { id: 'b', tag: '쳐묵쳐묵', ...rect(0, 1, 17, 18) },
    { id: 'c', tag: '인벤토리', ...rect(38, 39, 14, 15) },
    { id: 'd', tag: '' , ...rect(5, 6, 5, 6) },
  ], { cols: 40 });
  assert.deepEqual(names, [
    { id: 'a', name: '뚜벅뚜벅', x: 11.5, y: 1.5, align: 'center' },
    { id: 'b', name: '쳐묵쳐묵', x: 0, y: 18, align: 'start' },
    { id: 'c', name: '인벤토리', x: 40, y: 15, align: 'end' },
  ]);
});
