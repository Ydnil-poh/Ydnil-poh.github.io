import {
  assertTextureRenderPayload,
  decodeTextureRenderPayload,
  textureOpacityByValue,
} from './archive/textureRenderContract.mjs';
import { renderTextureStrokeSvg } from './archive/textureStrokes.mjs';
import { remapTexturePayloadTones, textureLodPolicies } from './archive/texturePipeline.mjs';
import type { TextureRenderPayload } from './archive/textureRenderContract.mjs';

type TextureRenderRole = 'field' | 'modal';
type TextureRenderSet = Partial<Record<TextureRenderRole, TextureRenderPayload>>;

function texturePlaceholder() {
  return '<span class="texture-placeholder">no texture</span>';
}

export function renderTextureSvg(payload: TextureRenderPayload | undefined) {
  if (!payload) {
    return texturePlaceholder();
  }

  assertTextureRenderPayload(payload);

  if (!payload.rle || !payload.rle.length) {
    return texturePlaceholder();
  }

  const width = Math.max(1, Math.floor(payload.width));
  const height = Math.max(1, Math.floor(payload.height));

  const cells = decodeTextureRenderPayload(payload);
  const rects: string[] = [];
  const roleOpacity = payload.role === 'field' ? 0.72 : 0.85;

  for (let y = 0; y < height; y += 1) {
    let x = 0;

    while (x < width) {
      const cellValue = cells[y * width + x];

      if (cellValue === 0) {
        x += 1;
        continue;
      }

      let runEnd = x + 1;
      while (runEnd < width && cells[y * width + runEnd] === cellValue) {
        runEnd += 1;
      }

      const opacity = (textureOpacityByValue[cellValue] ?? 1) * roleOpacity;

      rects.push(
        `<rect
          x="${x}"
          y="${y}"
          width="${runEnd - x}"
          height="1"
          fill="${payload.color}"
          opacity="${opacity.toFixed(3)}"
        />`
      );

      x = runEnd;
    }
  }

  return `<svg class="${payload.className}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${rects.join('')}</svg>`;
}

// The texture's negative space: rects covering exactly the cells the render
// leaves empty (margins, line gaps, paragraph gaps). Overlaying it in another
// color patterns the ground between the ink without touching the ink itself —
// the two attention channels share one tile in complementary space. Fill is
// full-strength currentColor; the overlay element grades the strength.
export function renderTextureInverseSvg(payload: TextureRenderPayload | undefined) {
  if (!payload) {
    return '';
  }

  assertTextureRenderPayload(payload);

  const width = Math.max(1, Math.floor(payload.width));
  const height = Math.max(1, Math.floor(payload.height));

  const cells = decodeTextureRenderPayload(payload);
  const rects: string[] = [];

  for (let y = 0; y < height; y += 1) {
    let x = 0;

    while (x < width) {
      if ((cells[y * width + x] ?? 0) !== 0) {
        x += 1;
        continue;
      }

      let runEnd = x + 1;
      while (runEnd < width && (cells[y * width + runEnd] ?? 0) === 0) {
        runEnd += 1;
      }

      rects.push(`<rect x="${x}" y="${y}" width="${runEnd - x}" height="1" fill="${payload.color}"/>`);

      x = runEnd;
    }
  }

  return `<svg class="${payload.className} archive-texture--inverse" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${rects.join('')}</svg>`;
}

// One stroke renderer, one source raster; each surface picks the resolution
// it can resolve. Field tiles (13-26px tall) use the pooled LOD grid, where
// line count carries LOD. The thumbnail keeps the full raster — pooling would
// break frames and rails it is large enough to show — and carries the
// record's field LOD as its weight palette.
const THUMB_WEIGHT_SCALE = 1.6;

function renderTextureThumbSvg(renders: TextureRenderSet | undefined) {
  if (!renders?.modal) return texturePlaceholder();
  const policy = textureLodPolicies[renders.field?.lod ?? 0] ?? textureLodPolicies[0];
  return renderTextureStrokeSvg(remapTexturePayloadTones({
    ...renders.modal,
    role: 'field',
    className: 'archive-texture archive-texture--field archive-texture--thumb',
  }, policy), { weightScale: THUMB_WEIGHT_SCALE });
}

export function renderTextureSet(renders: TextureRenderSet | undefined) {
  return {
    field: renders?.field ? renderTextureStrokeSvg(renders.field) : texturePlaceholder(),
    modal: renders?.modal ? renderTextureStrokeSvg(renders.modal) : texturePlaceholder(),
    thumb: renderTextureThumbSvg(renders),
  };
}
