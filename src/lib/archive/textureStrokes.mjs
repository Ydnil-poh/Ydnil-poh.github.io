import { assertTextureRenderPayload, decodeTextureRenderPayload } from './textureRenderContract.mjs';
import { textureLayoutProfile } from './texturePipeline.mjs';

// Draws a texture payload as strokes instead of filled cells.
//
// Each ink cell takes a direction from its same-tone neighbours:
//   - a same-tone neighbour to the left or right -> horizontal (text lines,
//     frame top/bottom, screen fill)
//   - otherwise a same-tone neighbour above or below -> vertical (frame sides)
//   - otherwise a same-tone diagonal neighbour -> diagonal
//   - otherwise a dot
// Tone sets stroke weight, not opacity. Every shape spends the same ink per
// cell for a given tone: a diagonal crosses a cell over sqrt(2) length, so it
// is drawn thinner by that factor, and a dot is a square of the same area.
// That keeps tone readable whatever direction a cell takes.

export const strokeWeightByTone = [0, 0.2, 0.36, 0.56];

const SQRT2 = Math.SQRT2;

function round(value) {
  return Number(value.toFixed(3));
}

export function classifyStrokeCells(cells, width, height) {
  const at = (x, y) => (x < 0 || x >= width || y < 0 || y >= height ? 0 : cells[y * width + x]);
  const kinds = new Array(width * height).fill(null);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const tone = at(x, y);
      if (!tone) continue;
      const same = (dx, dy) => at(x + dx, y + dy) === tone;
      // a lighter cell beside a darker one on its row is that line's
      // downsampled fringe, not a column of its own
      const fringe = at(x - 1, y) > tone || at(x + 1, y) > tone;
      let kind = 'dot';
      if (same(-1, 0) || same(1, 0) || fringe) kind = 'h';
      else if (same(0, -1) || same(0, 1)) kind = 'v';
      else if (same(-1, -1) || same(1, -1) || same(-1, 1) || same(1, 1)) kind = 'd';
      kinds[y * width + x] = kind;
    }
  }

  return kinds;
}

export function buildStrokePaths(payload, weightScale = 1) {
  const weightOf = (t) => Math.min(1, (strokeWeightByTone[t] ?? 0.5) * weightScale);
  assertTextureRenderPayload(payload);
  const width = Math.max(1, Math.floor(payload.width));
  const height = Math.max(1, Math.floor(payload.height));
  const cells = decodeTextureRenderPayload(payload);
  const kinds = classifyStrokeCells(cells, width, height);
  const tone = (x, y) => (x < 0 || x >= width || y < 0 || y >= height ? 0 : cells[y * width + x]);
  const kind = (x, y) => (x < 0 || x >= width || y < 0 || y >= height ? null : kinds[y * width + x]);

  // per tone: straight segments, diagonal segments (thinner), dots
  const groups = new Map();
  const group = (t) => {
    if (!groups.has(t)) groups.set(t, { straight: [], diagonal: [], dots: [] });
    return groups.get(t);
  };

  // horizontal runs: contiguous same-tone 'h' cells span their full cell edges
  for (let y = 0; y < height; y += 1) {
    let x = 0;
    while (x < width) {
      if (kind(x, y) !== 'h') { x += 1; continue; }
      const t = tone(x, y);
      let end = x + 1;
      while (end < width && kind(end, y) === 'h' && tone(end, y) === t) end += 1;
      group(t).straight.push(`M${x} ${y + 0.5}H${end}`);
      x = end;
    }
  }

  // vertical links: centre to centre between same-tone cells when either is
  // a vertical cell, so frame sides meet the corner cells of the top edge
  for (let x = 0; x < width; x += 1) {
    let y = 0;
    while (y < height - 1) {
      const t = tone(x, y);
      const linked = (yy) => t && tone(x, yy + 1) === t && (kind(x, yy) === 'v' || kind(x, yy + 1) === 'v');
      if (!linked(y)) { y += 1; continue; }
      let end = y + 1;
      while (end < height - 1 && linked(end)) end += 1;
      group(t).straight.push(`M${x + 0.5} ${y + 0.5}V${end + 0.5}`);
      y = end;
    }
  }

  // diagonals: each 'd' cell links to its same-tone diagonal neighbours
  // (drawn once per pair, from the upper cell)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const t = tone(x, y);
      if (!t) continue;
      for (const dx of [-1, 1]) {
        if (tone(x + dx, y + 1) !== t) continue;
        if (kind(x, y) !== 'd' && kind(x + dx, y + 1) !== 'd') continue;
        group(t).diagonal.push(`M${x + 0.5} ${y + 0.5}L${x + dx + 0.5} ${y + 1.5}`);
      }
      if (kind(x, y) === 'dot') {
        const side = Math.sqrt(weightOf(t));
        const inset = (1 - side) / 2;
        group(t).dots.push(`M${round(x + inset)} ${round(y + inset)}h${round(side)}v${round(side)}h${round(-side)}z`);
      }
    }
  }

  return [...groups.entries()].sort(([a], [b]) => a - b).map(([t, g]) => ({
    tone: t,
    weight: round(weightOf(t)),
    straight: g.straight.join(''),
    diagonal: g.diagonal.join(''),
    dots: g.dots.join(''),
  }));
}

export function renderTextureStrokeSvg(payload, options = {}) {
  if (!payload) return '';
  const width = Math.max(1, Math.floor(payload.width));
  const height = Math.max(1, Math.floor(payload.height));
  // same role strengths the filled-cell renderer used
  const opacity = options.opacity ?? (payload.role === 'field' ? 0.72 : 0.85);
  const color = payload.color;
  const parts = [];

  // weightScale: on surfaces where a cell is about a pixel (the 72x54
  // thumbnail draws 48 rows in 54px) the default weights leave half of each
  // row as paper and the texture washes out; scaling keeps the tone order.
  for (const g of buildStrokePaths(payload, options.weightScale ?? 1)) {
    if (g.straight) parts.push(`<path d="${g.straight}" fill="none" stroke="${color}" stroke-width="${g.weight}" stroke-linecap="butt"/>`);
    if (g.diagonal) parts.push(`<path d="${g.diagonal}" fill="none" stroke="${color}" stroke-width="${round(g.weight / SQRT2)}" stroke-linecap="round"/>`);
    if (g.dots) parts.push(`<path d="${g.dots}" fill="${color}"/>`);
  }

  // Field grids (12x3, 24x5, 40x7) do not keep the page's shape, and the
  // tile CSS is scoped away from injected markup, so the box ratio comes
  // from the source canvas every grid was pooled from.
  const aspect = `${textureLayoutProfile.width} / ${textureLayoutProfile.height}`;

  return `<svg class="${payload.className} archive-texture--stroke" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" style="aspect-ratio: ${aspect}" aria-hidden="true"><g opacity="${opacity}">${parts.join('')}</g></svg>`;
}
