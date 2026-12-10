import { assertTextureRenderPayload, decodeTextureRenderPayload, textureMaxCellValue, textureRenderPayloadSchemaVersion } from './textureRenderContract.mjs';

export const textureLayoutProfile = {
  width: 64,
  height: 48,
  margin: 4,
  paragraphGap: 1,
  youtubeBlockHeight: 8,
};

export const textureRenderProfiles = {
  field: {
    role: 'field',
    lod: 0,
    width: 24,
    height: 18,
    color: 'currentColor',
    className: 'archive-texture archive-texture--field',
  },
  modal: {
    role: 'modal',
    lod: 1,
    width: 64,
    height: 48,
    color: 'currentColor',
    className: 'archive-texture archive-texture--modal',
  },
};

export function youtubeDirectiveUrl(block) {
  const match = block.trim().match(/^!youtube\s+(https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be)\/\S+)/i);
  return match?.[1] ?? null;
}

export function quantizeTextureOpacity(opacity) {
  const numeric = Number(opacity);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.min(textureMaxCellValue, Math.round(numeric * textureMaxCellValue));
}

// Field tiles draw as strokes (textureStrokes.mjs), and at 13-26px tall a
// tile can only show so many separate lines: LOD is how many lines a tile
// resolves, not how many cells it holds. Each step adds lines (3 / 5 / 7)
// and horizontal precision (12 / 24 / 40 columns) for line ends. At 18px a
// row pitch of 4.5 / 2.7 / 1.9px stays a visible line at every step.
export const textureLodRenderResolutions = {
  0: { width: 12, height: 3 },
  1: { width: 24, height: 5 },
  2: { width: 40, height: 7 },
};

// allowedTones limits the stroke weights per LOD: LOD0 is one flat weight,
// LOD1 splits into light/full, LOD2 keeps the whole palette.
// bandInkCoverage: share of a source row's span that must be ink for that
// row to count toward its band.
export const textureLodPolicies = {
  0: { lod: 0, bandInkCoverage: 0.5, allowedTones: [2] },
  1: { lod: 1, bandInkCoverage: 0.5, allowedTones: [1, 3] },
  2: { lod: 2, bandInkCoverage: 0.5, allowedTones: [1, 2, 3] },
};

// Nearest allowed tone; ties resolve to the darker tone so mid coverage never
// fades below its LOD1 light/full split. Zero (paper) always passes through.
export function remapToneForPolicy(tone, policy) {
  const allowed = policy?.allowedTones;
  if (tone === 0 || !Array.isArray(allowed) || allowed.length === 0 || allowed.includes(tone)) return tone;
  let best = allowed[0];
  for (const candidate of allowed) {
    const candidateDistance = Math.abs(candidate - tone);
    const bestDistance = Math.abs(best - tone);
    if (candidateDistance < bestDistance || (candidateDistance === bestDistance && candidate > best)) {
      best = candidate;
    }
  }
  return best;
}

// Re-tones a payload through an LOD policy without resampling it. Surfaces
// large enough to resolve the source raster (mobile thumbnails, 72x54px)
// keep its structure — frames, rails, line ends — and show LOD through the
// weight palette alone: one flat weight at LOD0, the full palette at LOD2.
export function remapTexturePayloadTones(payload, policy) {
  const values = decodeTextureRenderPayload(payload).map((tone) => remapToneForPolicy(tone, policy));
  return { ...payload, rle: encodeRle4(values) };
}

export function semanticDensityForScore(score) {
  const numericScore = Number(score);
  if (!Number.isFinite(numericScore)) return 'low';
  if (numericScore > 0.72) return 'high';
  if (numericScore > 0.38) return 'medium';
  return 'low';
}

export function runtimeLodForNormalizedScore(normalizedRuntime) {
  const numericScore = Number(normalizedRuntime);
  if (!Number.isFinite(numericScore)) return 0;
  if (numericScore > 0.72) return 2;
  if (numericScore > 0.38) return 1;
  return 0;
}

// LOD listens to both observation channels: human runtime score and machine
// score (user-delegated AI reads). Both are attention, neither moves geometry.
export function attentionScoreFor(record) {
  const runtimeScore = Math.max(0, Number(record?.runtimeScore ?? record?.attentionSnapshot?.runtimeScore ?? 0) || 0);
  const machineScore = Math.max(0, Number(record?.machineScore ?? record?.attentionSnapshot?.machineScore ?? 0) || 0);
  return runtimeScore + machineScore;
}

export function normalizedRuntimeScore(record, runtimeScale = 0) {
  const scale = Number(runtimeScale);
  if (!Number.isFinite(scale) || scale <= 0) return 0;
  const attentionScore = attentionScoreFor(record);
  if (!Number.isFinite(attentionScore)) return 0;
  return Math.log1p(attentionScore) / scale;
}

// Human and machine attention render through separate channels, because
// they live on incompatible scales: human events accumulate per visitor
// (2–25 per record in practice) while a machine (user-delegated AI) read is
// one canonical unit of 0.30 per agent-day. A ratio-based hue could never
// surface the machine side — measured against real logs, every record
// rendered 'human'. So hue encodes only human attention presence, and
// machine attention renders as a graded olive wash (machineTint below).
export function attentionSourceFor(record) {
  const human = Math.max(0, Number(record?.runtimeScore ?? record?.attentionSnapshot?.runtimeScore ?? 0) || 0);
  return human > 0 ? 'human' : 'none';
}

// One canonical AI read (a full-confidence agent-day) earns visibility; a
// lone unverified UA match (0.18) does not.
export const machineAttentionThreshold = 0.3;

export function hasMachineAttention(record) {
  const machine = Math.max(0, Number(record?.machineScore ?? record?.attentionSnapshot?.machineScore ?? 0) || 0);
  return machine >= machineAttentionThreshold;
}

function machineAgentsOf(record) {
  return Math.max(0, Math.floor(Number(record?.machineAgents ?? record?.attentionSnapshot?.machineAgents ?? 0) || 0));
}

// Machine attention is a ratio channel, not a marker: a discrete existence
// badge saturates once crawler sweeps reach every record. The tint measures
// breadth, not volume — how many distinct verified USER-PROXY agents
// (category 'ai') have read the record. Crawlers are excluded: they sweep
// the whole field mechanically, which would paint a baseline on every tile.
// Normalized rebuild-locally against the widest-read record.
export function machineTintScale(records = []) {
  let scale = 0;
  for (const record of records) {
    scale = Math.max(scale, machineAgentsOf(record));
  }
  return scale;
}

export function machineTint(record, scale) {
  const numericScale = Number(scale);
  if (!Number.isFinite(numericScale) || numericScale <= 0) return 0;
  const agents = machineAgentsOf(record);
  if (agents < 1) return 0;
  return Number(Math.min(1, agents / numericScale).toFixed(4));
}

export function encodeRle4(values) {
  const rle = [];

  for (const value of values) {
    const previous = rle.at(-1);
    if (previous && previous[0] === value) {
      previous[1] += 1;
    } else {
      rle.push([value, 1]);
    }
  }

  return rle;
}

export function extractSemanticBlocks(rawBody, plainText) {
  return rawBody
    .split(/\n\s*\n/)
    .map((block, index) => {
      const youtubeUrl = youtubeDirectiveUrl(block);
      if (youtubeUrl) {
        return {
          id: `block-${index}`,
          kind: 'youtube',
          url: youtubeUrl,
        };
      }

      const text = plainText(block);
      if (!text) return null;

      return {
        id: `block-${index}`,
        kind: 'paragraph',
        text,
      };
    })
    .filter(Boolean);
}

export function generateTextureLayoutGraph(blocks, options = {}) {
  const profile = options.profile ?? textureLayoutProfile;
  const recordType = options.type ?? 'standard';
  const galleryCount = options.galleryImageCount ?? 0;

  const isMediaRail = recordType === 'mediaRail' && galleryCount > 0;
  const railWidth = isMediaRail ? 6 : 0;
  const railGap = isMediaRail ? 2 : 0;
  const textX = profile.margin + railWidth + railGap;
  const textWidth = profile.width - profile.margin - textX;

  let cursorY = 0;
  const nodes = [];

  if (isMediaRail) {
    const imageHeight = 4;
    const imageGap = 1;
    let railCursorY = 0;

    for (let i = 0; i < galleryCount && railCursorY + imageHeight <= profile.height; i += 1) {
      nodes.push({
        id: `node-${nodes.length}`,
        kind: 'imageBlock',
        sourceBlockId: `gallery-${i}`,
        x: profile.margin,
        y: railCursorY,
        width: railWidth,
        height: imageHeight,
      });
      railCursorY += imageHeight + imageGap;
    }
  }

    for (const block of blocks) {
      if (cursorY >= profile.height) break;

      if (block.kind === 'youtube') {

        const youtubeHeight = Math.max(
          10,
          Math.round(textWidth * 0.35)
        );

    const height = Math.min(
      youtubeHeight,
      profile.height - cursorY
    );  
      nodes.push({
        id: `node-${nodes.length}`,
        kind: 'mediaBlock',
        mediaType: 'youtube',
        sourceBlockId: block.id,
        x: textX,
        y: cursorY,
        width: textWidth,
        height,
        frame: true,
        playMarker: true,
      });
      cursorY += height + profile.paragraphGap;
      continue;
    }

    if (block.kind === 'paragraph') {
      const lines = [];
      let remaining = block.text.length;

      while (remaining > 0 && cursorY + lines.length < profile.height) {
        lines.push({ fillWidth: Math.min(textWidth, remaining) });
        remaining -= textWidth;
      }

      if (lines.length > 0) {
        nodes.push({
          id: `node-${nodes.length}`,
          kind: 'textBlock',
          sourceBlockId: block.id,
          x: textX,
          y: cursorY,
          width: textWidth,
          height: lines.length,
          lines,
        });
        cursorY += lines.length + profile.paragraphGap;
      }
    }
  }

  return {
    schemaVersion: 1,
    canvas: {
      width: profile.width,
      height: profile.height,
      unit: 'cell',
    },
    nodes,
  };
}

function createTextureCanvas(width, height) {
  return Array.from({ length: width * height }, () => 0);
}

function paintTextureCell(canvas, width, height, x, y, value) {
  if (x < 0 || x >= width || y < 0 || y >= height) return;
  canvas[y * width + x] = Math.max(0, Math.min(textureMaxCellValue, Math.floor(Number(value) || 0)));
}

function rasterizeTextBlock(canvas, graph, node) {
  for (let lineIndex = 0; lineIndex < node.lines.length; lineIndex += 1) {
    const line = node.lines[lineIndex];
    const y = node.y + lineIndex;
    for (let x = node.x; x < node.x + node.width; x += 1) {
      const insideText = x < node.x + line.fillWidth;
      paintTextureCell(canvas, graph.canvas.width, graph.canvas.height, x, y, insideText ? textureMaxCellValue : 0);
    }
  }
}

function rasterizeMediaBlock(canvas, graph, node) {
  for (let y = node.y; y < node.y + node.height; y += 1) {
    const isHorizontalEdge = y === node.y || y === node.y + node.height - 1;

    for (let x = node.x; x < node.x + node.width; x += 1) {
      const isVerticalEdge = x === node.x || x === node.x + node.width - 1;
      const centerX = Math.floor(node.x + node.width / 2);  
      const centerY = Math.floor(node.y + node.height / 2);
      
      const playMarker =
        (x === centerX - 1 && y === centerY - 1) ||
        (x === centerX - 1 && y === centerY) ||
        (x === centerX - 1 && y === centerY + 1) ||
        (x === centerX && y === centerY) ||
        (x === centerX + 1 && y === centerY);

      if (isHorizontalEdge || isVerticalEdge || playMarker) {
        paintTextureCell(canvas, graph.canvas.width, graph.canvas.height, x, y, textureMaxCellValue);
      } else {
        // screen fill: a light tone so the media block reads as a surface, not an outline
        paintTextureCell(canvas, graph.canvas.width, graph.canvas.height, x, y, 1);
      }
    }
  }
}

function rasterizeImageBlock(canvas, graph, node) {
  for (let y = node.y; y < node.y + node.height; y += 1) {
    const isHorizontalEdge = y === node.y || y === node.y + node.height - 1;

    for (let x = node.x; x < node.x + node.width; x += 1) {
      const isVerticalEdge = x === node.x || x === node.x + node.width - 1;

      if (isHorizontalEdge || isVerticalEdge) {
        paintTextureCell(canvas, graph.canvas.width, graph.canvas.height, x, y, textureMaxCellValue);
      } else {
        paintTextureCell(canvas, graph.canvas.width, graph.canvas.height, x, y, 1);
      }
    }
  }
}

const textureRasterizers = {
  textBlock: rasterizeTextBlock,
  mediaBlock: rasterizeMediaBlock,
  imageBlock: rasterizeImageBlock,
};

export function rasterizeTextureLayoutGraph(graph) {
  const canvas = createTextureCanvas(graph.canvas.width, graph.canvas.height);

  for (const node of graph.nodes) {
    textureRasterizers[node.kind]?.(canvas, graph, node);
  }

  return canvas;
}

// Band pooling: each target row is a band of source rows. A cell takes ink
// when any row of its band is ink across the cell's span, so short records
// never pool away to an empty tile; its tone is how much of the band is ink,
// so a band of dense text draws heavier than one crossing a paragraph gap.
// Ink per tile stays comparable across LODs; only the line count changes.
export function downsampleTextureBands(sourceValues, sourceWidth, sourceHeight, targetWidth, targetHeight, policy = textureLodPolicies[0]) {
  const threshold = policy.bandInkCoverage ?? 0.5;
  const values = [];

  for (let y = 0; y < targetHeight; y += 1) {
    const startY = Math.floor((y * sourceHeight) / targetHeight);
    const endY = Math.max(startY + 1, Math.floor(((y + 1) * sourceHeight) / targetHeight));

    for (let x = 0; x < targetWidth; x += 1) {
      const startX = Math.floor((x * sourceWidth) / targetWidth);
      const endX = Math.max(startX + 1, Math.ceil(((x + 1) * sourceWidth) / targetWidth));
      let inkedRows = 0;
      let ink = 0;

      for (let sourceY = startY; sourceY < endY; sourceY += 1) {
        let total = 0;
        for (let sourceX = startX; sourceX < endX; sourceX += 1) {
          total += sourceValues[sourceY * sourceWidth + sourceX];
        }
        const coverage = total / ((endX - startX) * textureMaxCellValue);
        if (coverage >= threshold) {
          inkedRows += 1;
          ink += coverage;
        }
      }

      values.push(inkedRows
        ? remapToneForPolicy(Math.max(1, quantizeTextureOpacity(ink / (endY - startY))), policy)
        : 0);
    }
  }

  return values;
}

export function textureRenderResolutionForLod(lod) {
  return textureLodRenderResolutions[lod] ?? textureLodRenderResolutions[0];
}

export function generateTextureRenderPayload(sourceValues, sourceWidth, sourceHeight, profile, lodPolicy = textureLodPolicies[profile.lod] ?? textureLodPolicies[0]) {
  const usesSourceMask = profile.role === 'modal' || (profile.width === sourceWidth && profile.height === sourceHeight);
  const renderLod = usesSourceMask ? profile.lod : lodPolicy.lod;
  const targetResolution = usesSourceMask
    ? { width: sourceWidth, height: sourceHeight }
    : textureRenderResolutionForLod(renderLod);
  const values = usesSourceMask
    ? sourceValues
    : downsampleTextureBands(
      sourceValues,
      sourceWidth,
      sourceHeight,
      targetResolution.width,
      targetResolution.height,
      lodPolicy
    );

  return assertTextureRenderPayload({
    schemaVersion: textureRenderPayloadSchemaVersion,
    role: profile.role,
    lod: renderLod,
    width: targetResolution.width,
    height: targetResolution.height,
    color: profile.color,
    className: profile.className,
    encoding: 'rle4',
    rle: encodeRle4(values),
  }, `${profile.role} texture render payload`);
}

export function generateTextureViewModel(record, plainText, options = {}) {
  const semanticBlocks = extractSemanticBlocks(record.rawBody, plainText);
  const layoutGraph = generateTextureLayoutGraph(semanticBlocks, {
    type: record.type,
    galleryImageCount: record.galleryImageUrls?.length ?? 0,
  });
  const rasterValues = rasterizeTextureLayoutGraph(layoutGraph);
  const normalizedRuntime = options.normalizedRuntime ?? normalizedRuntimeScore(record, options.runtimeLodScale);
  const runtimeLod = runtimeLodForNormalizedScore(normalizedRuntime);
  const lodPolicy = textureLodPolicies[runtimeLod];

  return {
    texture: {
      schemaVersion: 2,
      density: semanticDensityForScore(record.score),
      imageCount: record.imageUrls.length + record.galleryImageUrls.length,
      textLength: record.textLength,
      layout: {
        schemaVersion: layoutGraph.schemaVersion,
        nodeCount: layoutGraph.nodes.length,
        canvas: layoutGraph.canvas,
        documentType: record.type,
      },
      renders: Object.fromEntries(
        Object.entries(textureRenderProfiles).map(([key, profile]) => [
          key,
          generateTextureRenderPayload(
            rasterValues,
            layoutGraph.canvas.width,
            layoutGraph.canvas.height,
            profile,
            profile.role === 'field' ? lodPolicy : undefined
          ),
        ])
      ),
    },
    debug: {
      semanticBlocks,
      layoutGraph,
    },
  };
}
