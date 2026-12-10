import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyStrokeCells, buildStrokePaths, renderTextureStrokeSvg } from '../src/lib/archive/textureStrokes.mjs';
import { encodeRle4 } from '../src/lib/archive/texturePipeline.mjs';

function payload(width, height, cells) {
  return {
    schemaVersion: 2, role: 'modal', lod: 1, width, height,
    color: 'currentColor', className: 'archive-texture archive-texture--modal',
    encoding: 'rle4', rle: encodeRle4(cells),
  };
}

// 5x4 frame (tone 3) around a tone-1 screen, plus nothing else
const frame = [
  3, 3, 3, 3, 3,
  3, 1, 1, 1, 3,
  3, 1, 1, 1, 3,
  3, 3, 3, 3, 3,
];

test('frame edges take direction from same-tone neighbours', () => {
  const kinds = classifyStrokeCells(frame, 5, 4);
  assert.equal(kinds[0], 'h');      // top-left corner joins the top edge
  assert.equal(kinds[5], 'v');      // left side: right neighbour is screen, not frame
  assert.equal(kinds[6], 'h');      // screen fill reads as scan lines
});

test('stacked text lines stay horizontal instead of merging into a block', () => {
  const block = [3, 3, 3, 3, 3, 3];
  const groups = buildStrokePaths(payload(3, 2, block));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].straight, 'M0 0.5H3M0 1.5H3');
});

test('frame sides link into the corners of the top and bottom edges', () => {
  const [tone3] = buildStrokePaths(payload(5, 4, frame)).filter((g) => g.tone === 3);
  assert.match(tone3.straight, /M0\.5 0\.5V3\.5/);
  assert.match(tone3.straight, /M4\.5 0\.5V3\.5/);
});

test('diagonals are thinner by sqrt(2) so ink per cell matches', () => {
  const svg = renderTextureStrokeSvg(payload(2, 2, [3, 0, 0, 3]));
  assert.match(svg, /stroke-width="0\.396"/);
});

test('thumbnail keeps the full raster and carries field LOD as the weight palette', async () => {
  const { renderTextureSet } = await import('../src/lib/archiveTexture.ts');
  const { remapTexturePayloadTones, textureLodPolicies } = await import('../src/lib/archive/texturePipeline.mjs');
  const modal = { ...payload(5, 4, frame), role: 'modal', className: 'archive-texture archive-texture--modal' };
  const field = { ...payload(2, 1, [2, 2]), role: 'field', lod: 0 };

  // LOD0 flattens every tone to one weight; LOD2 keeps the frame/screen split
  assert.deepEqual([...new Set(remapTexturePayloadTones(modal, textureLodPolicies[0]).rle.map(([tone]) => tone))], [2]);
  assert.deepEqual(remapTexturePayloadTones(modal, textureLodPolicies[2]).rle, modal.rle);

  const flat = renderTextureSet({ field, modal }).thumb;
  const full = renderTextureSet({ field: { ...field, lod: 2 }, modal }).thumb;
  assert.match(flat, /viewBox="0 0 5 4"/);
  assert.match(flat, /archive-texture--thumb/);
  assert.equal((flat.match(/stroke-width="/g) ?? []).length, 1);
  assert.ok((full.match(/stroke-width="/g) ?? []).length > 1);
});
