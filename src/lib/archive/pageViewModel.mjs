import { renderTextureSet, renderTextureSvg } from '../archiveTexture.ts';
import { regionBoundarySegments } from './regionLayout.mjs';

// Region names written on the field like place names on a map: one per
// Region, at the centre of its footprint, all the same size (a name never
// grows with the Region's volume). Regions hugging a side edge anchor their
// name to that edge so it is not clipped. Positions are in cell units.
export function regionPlaceNames(regions, { cols }) {
  return (regions ?? [])
    .filter((region) => region?.tag && region.footprint?.rect)
    .map((region) => {
      const { minCol, maxCol, minRow, maxRow } = region.footprint.rect;
      const x = (minCol + maxCol + 1) / 2;
      const align = x < 3 ? 'start' : x > cols - 3 ? 'end' : 'center';
      return {
        id: region.id,
        name: region.tag,
        x: align === 'start' ? minCol : align === 'end' ? maxCol + 1 : x,
        y: (minRow + maxRow + 1) / 2,
        align,
      };
    });
}

export function createArchiveIndexView(manifest) {
  const fieldView = manifest.archiveView.field;
  const cols = fieldView.cols;
  const rows = fieldView.rows;
  const totalSlots = cols * rows;
  const recordByIdFromManifest = new Map(manifest.records.map((record) => [record.id, record]));

  const fieldRecords = fieldView.records.map((fieldRecord) => {
    const record = recordByIdFromManifest.get(fieldRecord.id);
    if (!record) return null;
    
    return {
      ...record,
      field: fieldRecord,
      textureSvg: renderTextureSet(record.texture?.renders),
    };
  }).filter((record) => record !== null);

  const occupiedSlots = new Set(fieldView.records.map((record) => record.slot));
  const emptyTiles = Array.from({ length: totalSlots }, (_, slot) => ({
    slot,
    col: slot % cols,
    row: Math.floor(slot / cols),
    tone: (slot * 13 + Math.floor(slot / cols) * 7) % 9,
  })).filter((tile) => !occupiedSlots.has(tile.slot));

  // Impressions are permanent but a tile sitting on the cell covers them; when
  // several impressions share a cell only the most recent one renders. Traces
  // carry their own texture payload (so removed records keep their last look);
  // older payload-less traces fall back to the live record's field render.
  const latestTraceBySlot = new Map();
  for (const trace of fieldView.traces ?? []) {
    if (!trace || occupiedSlots.has(trace.slot)) continue;
    const record = recordByIdFromManifest.get(trace.recordId);
    const textureSvg = trace.texture
      ? renderTextureSvg(trace.texture)
      : (record ? renderTextureSet(record.texture?.renders).field : null);
    if (!textureSvg) continue;
    latestTraceBySlot.set(trace.slot, {
      slot: trace.slot,
      col: trace.col,
      row: trace.row,
      recordId: trace.recordId,
      kind: trace.kind ?? 'moved',
      textureSvg,
    });
  }
  const traces = [...latestTraceBySlot.values()];

  const regionSeams = regionBoundarySegments(fieldView.regions ?? [], { cols, rows });
  const regionNames = regionPlaceNames(fieldView.regions, { cols });

  const clientRecords = fieldRecords.map(({ textureSvg, texture, ...record }) => ({
    ...record,
    textureSvg: {
      modal: textureSvg.modal,
    },
  }));

  return {
    fieldView,
    cols,
    rows,
    totalSlots,
    fieldRecords,
    emptyTiles,
    traces,
    regionSeams,
    regionNames,
    clientRecords,
    recordById: new Map(fieldRecords.map((record) => [record.id, record])),
    selected: fieldRecords[0],
  };
}
