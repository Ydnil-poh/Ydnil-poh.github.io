// The tile the Field guide points at when it explains a tile.
//
// Chosen for legibility, not standing: the tile that shows the most of the
// guide's visual channels at once (terracotta human hue, olive AI wash), so
// a first-time visitor can see what the words describe. Never "newest" or
// "most read" — both would hand the guide's spotlight to the very
// advantages the Field refuses. Ties go to the tile nearest the field's
// centre, then to the id, so the choice is deterministic per build.
import { attentionSourceFor, machineTint } from './texturePipeline.mjs';

export function pickGuideExample(fieldRecords, { cols, rows, machineScale }) {
  const centerCol = (cols - 1) / 2;
  const centerRow = (rows - 1) / 2;
  let best = null;
  for (const record of fieldRecords ?? []) {
    const features =
      (attentionSourceFor(record.attentionSnapshot) === 'human' ? 1 : 0) +
      (machineTint(record.attentionSnapshot, machineScale) > 0 ? 1 : 0);
    const distance = Math.hypot(record.field.col - centerCol, record.field.row - centerRow);
    const candidate = { id: String(record.id), features, distance };
    if (
      !best ||
      candidate.features > best.features ||
      (candidate.features === best.features &&
        (candidate.distance < best.distance ||
          (candidate.distance === best.distance && candidate.id < best.id)))
    ) {
      best = candidate;
    }
  }
  return best?.id ?? null;
}
