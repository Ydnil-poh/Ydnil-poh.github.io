import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectEmbeddingsToPositions, resolveEmbeddingProjection } from '../src/lib/archive/embeddingProjection.mjs';
import { deriveFieldTraces, generateFieldViewModel, mergeFieldTraces } from '../src/lib/archive/fieldViewModel.mjs';
import { incrementalRegionLayout } from '../src/lib/archive/regionLayout.mjs';
import { attentionScoreFor, generateTextureViewModel, normalizedRuntimeScore } from '../src/lib/archive/texturePipeline.mjs';
import { textureOpacityByValue } from '../src/lib/archive/textureRenderContract.mjs';
import { SITE_URL } from '../site.config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const recordsDir = path.join(root, 'src', 'content', 'records');
const outputPath = path.join(root, 'public', 'archive-manifest.json');
const supabaseUrl = process.env.SUPABASE_URL ?? process.env.PUBLIC_SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseStorageBucket = process.env.SUPABASE_STORAGE_BUCKET ?? 'img';
const embeddingDimensions = 64;
const isSleepRebuild = process.argv.includes('--sleep-rebuild') || process.env.ARCHIVE_REBUILD_MODE === 'sleep';
const isRegionReseed = process.argv.includes('--region-reseed') || process.env.ARCHIVE_REGION_RESEED === '1';
const isRecalculateProjection = process.argv.includes('--recalculate-projection') || process.env.ARCHIVE_RECALCULATE_PROJECTION === '1';
const rebuildMode = isRegionReseed ? 'region-reseed' : (isSleepRebuild ? 'sleep' : 'general');
const markdownExtensions = new Set(['.md', '.markdown', '.mdx']);
const manifestSchemaVersion = 10;

async function listMarkdownFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = await Promise.all(entries.map(async (entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return listMarkdownFiles(fullPath);
    if (markdownExtensions.has(path.extname(entry.name))) return [fullPath];
    return [];
  }));
  return files.flat();
}

function parseFrontmatter(raw) {
  if (!raw.startsWith('---')) return { data: {}, body: raw };
  const end = raw.indexOf('\n---', 3);
  if (end === -1) return { data: {}, body: raw };
  const block = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).trim();
  const data = {};

  const unquote = (item) => item.trim().replace(/^['"]|['"]$/g, '');
  const lines = block.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    const value = rawValue.trim();

    // Obsidian writes list properties as a YAML block list:
    //   tags:
    //     - 뚜벅뚜벅
    const listItems = [];
    if (value === '') {
      while (i + 1 < lines.length) {
        const item = lines[i + 1].match(/^\s*-\s*(.*)$/);
        if (!item) break;
        listItems.push(unquote(item[1]));
        i += 1;
      }
    }

    if (listItems.length > 0) {
      data[key] = listItems.filter(Boolean);
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = value.slice(1, -1).split(',').map(unquote).filter(Boolean);
    } else if (/^\d+(\.\d+)?$/.test(value)) {
      data[key] = Number(value);
    } else {
      data[key] = value.replace(/^['"]|['"]$/g, '');
    }
  }
  return { data, body };
}

function slugFromFile(file) {
  return path
    .relative(recordsDir, file)
    .replace(/\\/g, '/')
    .replace(/\.(md|markdown|mdx)$/i, '')
    .toLowerCase();
}

function plainText(body) {
  return body
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/[`*_>#\-[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractImages(body) {
  const markdownImages = [...body.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1]);
  const htmlImages = [...body.matchAll(/<img\b[^>]*src=['"]([^'"]+)['"][^>]*>/gi)].map((match) => match[1]);
  return [...markdownImages, ...htmlImages].filter(Boolean);
}

function normalizeStorageFolder(folder) {
  return String(folder ?? '').trim().replace(/^\/+|\/+$/g, '');
}

function naturalCompare(a, b) {
  return new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare(a, b);
}

function publicStorageUrl(folder, name) {
  const objectPath = [folder, name]
    .filter(Boolean)
    .join('/')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${encodeURIComponent(supabaseStorageBucket)}/${objectPath}`;
}

async function listStorageImages(folder) {  
  const normalizedFolder = normalizeStorageFolder(folder);
  if (!supabaseUrl || !supabaseServiceKey || !normalizedFolder) return [];

  const endpoint = `${supabaseUrl.replace(/\/$/, '')}/storage/v1/object/list/${encodeURIComponent(supabaseStorageBucket)}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      prefix: normalizedFolder,
      limit: 1000,
      offset: 0,
      sortBy: { column: 'name', order: 'asc' },
    }),
  });

  if (!response.ok) {
    console.warn(`storage list skipped for ${normalizedFolder}: ${response.status} ${await response.text()}`);
    return [];
  }

  const objects = await response.json();

  return objects
    .filter((object) => 
      object?.metadata?.mimetype?.startsWith('image/')
    )
    .map((object) => object.name)
    .sort(naturalCompare)
    .map((name) => publicStorageUrl(normalizedFolder, name));
}

function tokensFor(text) {
  const latin = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  const hangul = text.match(/[가-힣]{2,}/g) ?? [];
  const hangulNgrams = hangul.flatMap((word) => {
    const chars = [...word];
    if (chars.length <= 3) return [word];
    return chars.slice(0, -2).map((_, index) => chars.slice(index, index + 3).join(''));
  });
  return [...latin, ...hangul, ...hangulNgrams];
}

function hashToken(token) {
  const hash = createHash('sha1').update(token).digest();
  return { index: hash[0] % embeddingDimensions, sign: hash[1] % 2 === 0 ? 1 : -1 };
}

function embeddingFor(text) {
  const vector = Array.from({ length: embeddingDimensions }, () => 0);
  for (const token of tokensFor(text)) {
    const { index, sign } = hashToken(token);
    vector[index] += sign;
  }
  const magnitude = Math.hypot(...vector) || 1;
  return vector.map((value) => Number((value / magnitude).toFixed(6)));
}

function cosineSimilarity(a, b) {
  return a.reduce((sum, value, index) => sum + value * b[index], 0);
}

function normalizeScore(value, min, max) {
  if (max <= min) return 0.5;
  return Number(((value - min) / (max - min)).toFixed(4));
}


async function readJsonFromFile(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn(`previous archive manifest file ignored: ${error.message}`);
    }
    return null;
  }
}

async function readJsonFromUrl(url) {
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) {
      console.warn(`previous archive manifest url ignored: ${response.status} ${response.statusText}`);
      return null;
    }
    return await response.json();
  } catch (error) {
    console.warn(`previous archive manifest url ignored: ${error.message}`);
    return null;
  }
}

async function readPreviousManifest() {
  const deployedManifestUrl = process.env.ARCHIVE_PREVIOUS_MANIFEST_URL
    ?? (process.env.GITHUB_ACTIONS ? new URL('/archive-manifest.json', SITE_URL).href : null);

  // A reseed discards the previous layout but still needs the deployed field
  // to know which cells records leave behind, so it reads the same source.
  if (deployedManifestUrl) {
    const deployedManifest = await readJsonFromUrl(deployedManifestUrl);
    if (deployedManifest) return deployedManifest;
  }

  return readJsonFromFile(outputPath);
}


function relationRows(records, source) {
  return records
    .filter((candidate) => candidate.id !== source.id)
    .map((candidate) => {
      const similarity = Math.max(
        0,
        cosineSimilarity(source.embedding, candidate.embedding)
      );

      const cosineDistance = Number(
        Math.max(0, Math.min(2, 1 - similarity)).toFixed(4)
      );

      const sharedTags = candidate.tags.filter(
        (tag) => source.tags.includes(tag)
      ).length;

      const relationWeight = Number(
        (sharedTags + similarity * 0.2).toFixed(4)
      );

      return {
        id: candidate.id,
        cosineDistance,
        relationWeight,
      };
    })
    .filter((relation) => relation.relationWeight > 0)
    .sort((a, b) => b.relationWeight - a.relationWeight)
    .slice(0, 8);
}

function emptyAttentionSnapshot() {
  return {
    views: 0,
    tileClicks: 0,
    opens: 0,
    pageViews: 0,
    runtimeScore: 0,
    humanModalOpen: 0,
    humanFullOpen: 0,
    humanScore: 0,
    machineAccess: 0,
    machineScore: 0,
    machineAgents: 0,
    machineAiReads: 0,
    lastEventAt: null,
  };
}

function semanticDensityFor(record) {
  const topRelations = record.relations.slice(0, 4);
  const relationDensity = topRelations.length === 0
    ? 0
    : topRelations.reduce((sum, relation) => sum + Math.max(0, relation.relationWeight), 0) / topRelations.length;
  const recurrence = Math.min(1, tokensFor([record.title, record.excerpt].join(' ')).length / 36);
  return Number((relationDensity * 0.72 + recurrence * 0.28).toFixed(6));
}

async function supabaseUpsert(table, rows, onConflict) {
  if (!supabaseUrl || !supabaseServiceKey || rows.length === 0) return false;
  const endpoint = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates',
    },
    body: JSON.stringify(rows),
  });
  if (!response.ok) throw new Error(`Supabase ${table} sync failed: ${response.status} ${await response.text()}`);
  return true;
}

async function fetchAttentionSnapshots(ids) {
  if (!supabaseUrl || !supabaseServiceKey || ids.length === 0) return new Map();
  const quoted = ids.map((id) => `"${String(id).replaceAll('\"', '\\"')}"`).join(',');
  const endpoint = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/archive_records?select=slug,views,tile_clicks,opens,page_views,runtime_score,human_modal_open,human_full_open,human_score,machine_access,machine_score,last_event_at&slug=in.(${quoted})`;
  const response = await fetch(endpoint, {
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
    },
  });
  if (!response.ok) {
    console.warn(`attention metrics fetch skipped: ${response.status} ${await response.text()}`);
    return new Map();
  }
  const rows = await response.json();
  return new Map(rows.map((row) => [row.slug, {
    views: Number(row.views ?? 0),
    tileClicks: Number(row.tile_clicks ?? 0),
    opens: Number(row.opens ?? 0),
    pageViews: Number(row.page_views ?? 0),
    runtimeScore: Number(row.runtime_score ?? 0),
    humanModalOpen: Number(row.human_modal_open ?? row.tile_clicks ?? 0),
    humanFullOpen: Number(row.human_full_open ?? row.opens ?? 0),
    humanScore: Number(row.human_score ?? row.runtime_score ?? 0),
    machineAccess: Number(row.machine_access ?? 0),
    machineScore: Number(row.machine_score ?? 0),
    lastEventAt: row.last_event_at ?? null,
  }]));
}

// Breadth of AI attention: how many distinct user-proxy agents have read
// each record, plus how many such reads landed. Only the 'ai' category
// counts — crawlers sweep every record mechanically within days of
// publication (observed: a 3-agent crawler baseline on the entire field),
// so including them paints tiles nobody's question ever touched. Verified
// hits only, so a spoofed UA never adds a species; reads count 200s so
// redirect pairs don't double. Aggregated from machine_events at build
// time — set semantics can't live in a counter column.
async function fetchAiReadStats() {
  if (!supabaseUrl || !supabaseServiceKey) return new Map();
  const statsBySlug = new Map();
  const pageSize = 1000;

  for (let offset = 0; ; offset += pageSize) {
    const endpoint = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/machine_events`
      + `?select=record_slug,agent,status:metadata->>status&category=eq.ai&confidence=gte.1&record_slug=not.is.null`
      + `&limit=${pageSize}&offset=${offset}`;
    const response = await fetch(endpoint, {
      headers: {
        apikey: supabaseServiceKey,
        Authorization: `Bearer ${supabaseServiceKey}`,
      },
    });
    if (!response.ok) {
      console.warn(`ai read stats fetch skipped: ${response.status} ${await response.text()}`);
      return new Map();
    }
    const rows = await response.json();
    for (const row of rows) {
      if (!row.record_slug || !row.agent) continue;
      if (!statsBySlug.has(row.record_slug)) statsBySlug.set(row.record_slug, { agents: new Set(), reads: 0 });
      const stats = statsBySlug.get(row.record_slug);
      stats.agents.add(row.agent);
      if (String(row.status) === '200') stats.reads += 1;
    }
    if (rows.length < pageSize) break;
  }

  return new Map([...statsBySlug].map(([slug, stats]) => [slug, { agents: stats.agents.size, reads: stats.reads }]));
}

function recordSnapshotRows(records, rebuildId) {
  return records.map((record) => {
    const relationWeights = record.relations.map((relation) => Number(relation.relationWeight ?? 0));
    const relationWeightSum = relationWeights.reduce((sum, value) => sum + value, 0);
    const attention = record.attentionSnapshot ?? emptyAttentionSnapshot();

    return {
      rebuild_id: rebuildId,
      record_slug: record.id,
      region_id: record.regionId,
      layout_slot: record.layoutSlot,
      position: record.position,
      score: record.score,
      content_hash: record.contentHash,
      relation_count: record.relations.length,
      relation_weight_sum: Number(relationWeightSum.toFixed(4)),
      runtime_score: Number(attention.runtimeScore ?? 0),
      human_score: Number(attention.humanScore ?? 0),
      machine_score: Number(attention.machineScore ?? 0),
      metadata: {
        relationIds: record.relations.map((relation) => relation.id),
        topRelationWeights: record.relations.slice(0, 4).map((relation) => relation.relationWeight),
        footprintRegionId: record.regionId,
      },
    };
  });
}

function changedRecordCount(records, previousManifest) {
  const previousHashes = new Map((previousManifest?.records ?? [])
    .filter((record) => record?.id)
    .map((record) => [record.id, record.contentHash ?? null]));
  return records.filter((record) => previousHashes.get(record.id) !== record.contentHash).length;
}

function layoutEventRows(layoutEvents, rebuildId) {
  return layoutEvents.map((event, index) => ({
    rebuild_id: rebuildId,
    event_index: index,
    event_type: event.eventType,
    record_slug: event.recordId,
    region_id: event.regionId,
    from_slot: event.fromSlot,
    to_slot: event.toSlot,
    anchor_slug: event.anchorId,
    anchor_kind: event.anchorKind,
    metadata: event.metadata ?? {},
  }));
}

function regionSnapshotRows(regions, rebuildId) {
  return regions.map((region) => ({
    rebuild_id: rebuildId,
    region_id: region.id,
    tag: region.tag,
    seed_slot: region.seedSlot,
    footprint: region.footprint,
    occupied_slots: region.stats?.occupiedSlots ?? 0,
    available_slots: region.stats?.availableSlots ?? 0,
    density: region.stats?.density ?? 0,
    metadata: {},
  }));
}

async function supabaseRest(pathAndQuery, init = {}) {
  const endpoint = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/${pathAndQuery}`;
  const response = await fetch(endpoint, {
    ...init,
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) throw new Error(`Supabase request failed (${pathAndQuery}): ${response.status} ${await response.text()}`);
  return response;
}

// Records deleted from the repo are tombstoned, not erased: the row keeps its
// history (events, snapshots) and gains removed_at. Reappearing slugs are
// resurrected by the regular upsert clearing removed_at. Derived relation rows
// of removed records are deleted outright.
async function tombstoneRemovedRecords(currentSlugs) {
  const response = await supabaseRest('archive_records?select=slug&removed_at=is.null');
  const rows = await response.json();
  const staleSlugs = rows.map((row) => row.slug).filter((slug) => !currentSlugs.has(slug));
  if (staleSlugs.length === 0) return staleSlugs;

  const quoted = staleSlugs.map((slug) => `"${String(slug).replaceAll('"', '\\"')}"`).join(',');
  await supabaseRest(`archive_records?slug=in.(${quoted})`, {
    method: 'PATCH',
    body: JSON.stringify({ removed_at: new Date().toISOString() }),
    headers: { Prefer: 'return=minimal' },
  });
  await supabaseRest(`archive_relations?source_slug=in.(${quoted})`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  await supabaseRest(`archive_relations?target_slug=in.(${quoted})`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  return staleSlugs;
}

async function syncSupabase(records, history = {}) {
  if (!supabaseUrl || !supabaseServiceKey) {
    console.log('supabase sync skipped: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set');
    return;
  }
  const recordRows = records.map((record) => ({
    slug: record.id,
    title: record.title,
    body_digest: record.contentHash,
    metadata: {
      date: record.date,
      location: record.location,
      type: record.type,
      excerpt: record.excerpt,
      imageUrls: record.imageUrls,
      galleryFolder: record.galleryFolder,
      galleryImageUrls: record.galleryImageUrls,
      url: record.url,
      embeddingRef: record.embeddingRef,
      embeddingModel: record.embeddingModel,
    },
    score: record.score,
    position: record.position,
    removed_at: null,
    updated_at: new Date().toISOString(),
  }));
  const embeddingRows = records.map((record) => ({
    record_slug: record.id,
    embedding: `[${record.embedding.join(',')}]`,
    model: record.embeddingModel,
    content_hash: record.contentHash,
    updated_at: new Date().toISOString(),
  }));
  const relationRowsForSync = records.flatMap((record) => record.relations.map((relation) => ({
    source_slug: record.id,
    target_slug: relation.id,
    cosine_distance: relation.cosineDistance,
    relation_weight: relation.relationWeight,
    updated_at: new Date().toISOString(),
  })));
  await supabaseUpsert('archive_records', recordRows, 'slug');
  await supabaseUpsert('archive_embeddings', embeddingRows, 'record_slug');
  await supabaseUpsert('archive_relations', relationRowsForSync, 'source_slug,target_slug');

  if (history.rebuildId && history.generatedAt) {
    await supabaseUpsert('archive_rebuilds', [{
      id: history.rebuildId,
      generated_at: history.generatedAt,
      rebuild_mode: history.rebuildMode,
      manifest_schema_version: manifestSchemaVersion,
      record_count: records.length,
      changed_record_count: history.changedRecordCount ?? records.length,
    }], 'id');
    await supabaseUpsert('archive_record_snapshots', recordSnapshotRows(records, history.rebuildId), 'rebuild_id,record_slug');
    await supabaseUpsert('archive_region_snapshots', regionSnapshotRows(history.regions ?? [], history.rebuildId), 'rebuild_id,region_id');
    await supabaseUpsert('archive_layout_events', layoutEventRows(history.layoutEvents ?? [], history.rebuildId), 'rebuild_id,event_index');
  }

  if (isSleepRebuild) {
    const staleSlugs = await tombstoneRemovedRecords(new Set(records.map((record) => record.id)));
    if (staleSlugs.length > 0) console.log(`tombstoned removed records: ${staleSlugs.join(', ')}`);
  }

  console.log(`supabase sync complete: ${recordRows.length} records, ${embeddingRows.length} embeddings, ${relationRowsForSync.length} relations`);
}

const files = await listMarkdownFiles(recordsDir);
const rebuildId = randomUUID();
const generatedAt = new Date().toISOString();
const initial = await Promise.all(files.map(async (file) => {
  const raw = await readFile(file, 'utf8');
  const { data, body } = parseFrontmatter(raw);
  const text = plainText(body);
  const images = extractImages(body);
  const galleryFolder = normalizeStorageFolder(data.galleryFolder);
  const galleryImageUrls = await listStorageImages(galleryFolder);
  const normalizedType = data.type === 'mediaRail' ? 'mediaRail' : 'standard';
  const searchableText = [data.title, data.excerpt, data.location, normalizedType, text].filter(Boolean).join('\n');
  const embedding = embeddingFor(searchableText);
  const contentHash = createHash('sha256').update(`${JSON.stringify(data)}\n${body}`).digest('hex');

  return {
    id: slugFromFile(file),
    title: data.title ?? slugFromFile(file),
    date: data.date ?? '',
    location: data.location ?? '',
    type: normalizedType,
    visibility: data.visibility ?? 'public',
    excerpt: data.excerpt ?? text.slice(0, 140),
    tags: Array.isArray(data.tags) ? data.tags : [data.tags].filter(Boolean),
    source: data.source ?? '',
    imageUrls: images,
    galleryFolder,
    galleryImageUrls,
    textLength: text.replace(/\s/g, '').length,
    rawBody: body,
    contentHash,
    embedding,
    embeddingModel: `local-feature-hash-ko-en-${embeddingDimensions}`,
    manualSemanticScore: data.semanticScore,
  };
}));

const publicRecords = initial.filter((record) => record.visibility !== 'private');

// Daytime score increments are provisional (repeated fetches or clicks
// within one visit inflate them); the sleep rebuild canonicalizes both
// channels from their raw event logs — machine with (agent, record, day)
// dedup, human with (session, record, event_type) dedup — before the
// attention snapshot is read, so tonight's rendering uses canonical values.
// Runs before layout, so a failure here must not fail the build.
if (isSleepRebuild && supabaseUrl && supabaseServiceKey) {
  for (const fn of ['recompute_machine_scores', 'recompute_human_scores']) {
    try {
      const response = await supabaseRest(`rpc/${fn}`, { method: 'POST', body: '{}' });
      const affected = await response.json();
      console.log(`${fn}: ${affected} records canonicalized`);
    } catch (error) {
      console.warn(`${fn} skipped: ${error.message}`);
    }
  }
}

const attentionSnapshots = await fetchAttentionSnapshots(publicRecords.map((record) => record.id));
const aiReadStats = await fetchAiReadStats();
const recordsWithAttention = publicRecords.map((record) => ({
  ...record,
  attentionSnapshot: {
    ...(attentionSnapshots.get(record.id) ?? emptyAttentionSnapshot()),
    machineAgents: aiReadStats.get(record.id)?.agents ?? 0,
    machineAiReads: aiReadStats.get(record.id)?.reads ?? 0,
  },
}));
const recordsRuntimeLodScale = Math.max(...recordsWithAttention.map((record) => Math.log1p(attentionScoreFor(record))), 0);
const recordsWithRelations = recordsWithAttention.map((record) => ({ ...record, relations: relationRows(recordsWithAttention, record) }));
const densityValues = recordsWithRelations.map(semanticDensityFor);
const densityMin = Math.min(...densityValues, 0);
const densityMax = Math.max(...densityValues, 1);

const scored = recordsWithRelations.map((record, index) => ({
  ...record,
  score: Number.isFinite(record.manualSemanticScore) ? Number(record.manualSemanticScore.toFixed(4)) : normalizeScore(densityValues[index], densityMin, densityMax),
}));

const previousManifest = await readPreviousManifest();
const changedRecords = changedRecordCount(scored, previousManifest);
const embeddingProjection = resolveEmbeddingProjection({
  previous: previousManifest?.embeddingProjection,
  embeddings: scored.map((record) => record.embedding),
  dimensions: embeddingDimensions,
  embeddingModel: `local-feature-hash-ko-en-${embeddingDimensions}`,
  recalculate: isRecalculateProjection,
  now: generatedAt,
});
console.log(embeddingProjection.reused
  ? `embedding projection: reusing persisted axes x=${embeddingProjection.state.xAxis} y=${embeddingProjection.state.yAxis} (created ${embeddingProjection.state.createdAt})`
  : `embedding projection: selected fresh axes x=${embeddingProjection.state.xAxis} y=${embeddingProjection.state.yAxis} (${embeddingProjection.reason})`);
const regionLayout = incrementalRegionLayout(scored, previousManifest, (records) => projectEmbeddingsToPositions(records, embeddingProjection.state), undefined, {
  sleepRebuild: isSleepRebuild,
  regionReseed: isRegionReseed,
});
const laidOutRecords = regionLayout.records;
const regions = regionLayout.regions;
const layoutEvents = regionLayout.layoutEvents ?? [];

const semanticRecords = laidOutRecords.map((record) => ({
  ...record,
  embeddingRef: {
    provider: 'supabase',
    table: 'archive_embeddings',
    key: record.id,
  },
  url: `/records/${record.id}/`,
}));

const recordsWithTexture = semanticRecords.map((record) => {
  const textureViewModel = generateTextureViewModel(record, plainText, {
    normalizedRuntime: normalizedRuntimeScore(record, recordsRuntimeLodScale),
  });
  return {
    ...record,
    textureViewModel,
  };
});

const records = recordsWithTexture.map((record) => ({
  id: record.id,
  slug: record.id,
  title: record.title,
  date: record.date,
  location: record.location,
  type: record.type,
  excerpt: record.excerpt,
  tags: record.tags,
  displayDensity: record.score,
  score: record.score,
  scoreMeaning: 'semantic density',
  position: record.position,
  layoutSlot: record.layoutSlot,
  regionId: record.regionId,
  related: record.relations.map((relation) => relation.id),
  relationSummary: record.relations.map((relation) => ({
    id: relation.id,
    weight: relation.relationWeight,
  })),
  attentionSnapshot: {
    ...record.attentionSnapshot,
    semantics: 'nightly snapshot only; source of truth remains Supabase archive_events/archive_records',
  },
  texture: record.textureViewModel.texture,
  imageUrls: record.imageUrls,
  galleryFolder: record.galleryFolder,
  galleryImageUrls: record.galleryImageUrls,
  contentHash: record.contentHash,
  embeddingRef: record.embeddingRef,
  embeddingModel: record.embeddingModel,
  url: record.url,
}));

// Records that existed in the previous manifest but are gone now vanished from
// the field — that erasure is an observation too, recorded as a layout event
// and left behind as a permanent trace at their last cell.
const currentRecordIds = new Set(records.map((record) => record.id));
const previousRecordsById = new Map((previousManifest?.records ?? [])
  .filter((record) => record?.id)
  .map((record) => [record.id, record]));
const previousSlotsById = new Map((previousManifest?.archiveView?.field?.records ?? [])
  .filter((record) => record?.id)
  .map((record) => [record.id, record.slot]));
for (const [id, previousRecord] of previousRecordsById) {
  if (currentRecordIds.has(id)) continue;
  const fromSlot = previousSlotsById.get(id) ?? previousRecord.layoutSlot ?? null;
  if (!Number.isInteger(fromSlot)) continue;
  layoutEvents.push({
    eventType: 'record.removed',
    recordId: id,
    regionId: previousRecord.regionId ?? null,
    fromSlot,
    toSlot: null,
    anchorId: null,
    anchorKind: null,
    metadata: { lastKnownSlot: fromSlot },
  });
}

// Traces are permanent impressions: carry every previous one forward and add
// this rebuild's vacated cells, each with a snapshot of the texture that sat
// there (so removed records keep their last look). A region reseed keeps the
// field's memory too: its old cells become traces like any other move.
const fieldRenderById = new Map(recordsWithTexture.map((record) => [record.id, record.textureViewModel.texture.renders.field]));
const newTraces = deriveFieldTraces(layoutEvents).map((trace) => ({
  ...trace,
  rebuildId,
  texture: fieldRenderById.get(trace.recordId)
    ?? previousRecordsById.get(trace.recordId)?.texture?.renders?.field
    ?? null,
}));
const fieldTraces = mergeFieldTraces(
  previousManifest?.archiveView?.field?.traces ?? [],
  newTraces
);

const archiveView = {
  field: generateFieldViewModel(records, undefined, regions, fieldTraces),
};

const manifest = {
  schemaVersion: manifestSchemaVersion,
  generatedAt,
  rebuild: {
    id: rebuildId,
    mode: rebuildMode,
    changedRecordCount: changedRecords,
  },
  source: 'src/content/records',
  storage: { provider: 'supabase', bucket: supabaseStorageBucket },
  semanticLayer: {
    provider: 'supabase-backed-nightly-precompute',
    embeddingModel: `local-feature-hash-ko-en-${embeddingDimensions}`,
    embeddingRef: { table: 'archive_embeddings', key: 'record_slug' },
    relationRef: { table: 'archive_relations', distance: 'cosine' },
    manifestPolicy: 'render snapshot only; raw vectors are excluded',
  },
  embeddingProjection: {
    ...embeddingProjection.state,
    persistence: 'axes are state; carried forward across rebuilds, re-derived only on --recalculate-projection or embedding model change',
  },
  spatialPolicy: {
    interpretation: 'semantic density terrain',
    scoreMeaning: ['semantic density', 'recurrence', 'relational gravity', 'archival weight'],
    attentionSignal: 'human attention may cause weak nightly spatial drift but is not semantic gravity',
    excludes: ['raw embeddings', 'live views', 'engagement ranking', 'popularity'],
    persistence: 'nightly rebuilds should preserve spatial memory and allow only local drift',
    regionMode: 'tag-scoped incremental layout with persisted Region seeds and footprints',
    rebuildMode,
  },
  analytics: {
    provider: 'supabase',
    table: 'archive_records',
    eventTable: 'archive_events',
    eventFunction: 'record_archive_event',
    sourceOfTruth: 'backend',
    frontmatterPolicy: 'ignored',
    snapshotSemantics: 'attention metrics in this manifest are frozen at rebuild time; live source of truth remains Supabase',
    rebuildUse: 'nightly attention metrics may weakly drift spatial placement but do not change semantic density directly',
    historyPolicy: 'store observations, not interpretations; rebuild snapshots and layout events are append-only audit facts',
  },
  historyLayer: {
    principle: 'Store observations, not interpretations.',
    rebuildTable: 'archive_rebuilds',
    recordSnapshotTable: 'archive_record_snapshots',
    layoutEventTable: 'archive_layout_events',
    excludedInterpretations: ['growth_role', 'growth_color', 'bridge', 'centrality_algorithm'],
  },
  counts: {
    records: records.length,
    images: records.reduce((sum, record) => sum + record.imageUrls.length + record.galleryImageUrls.length, 0),
  },
  archiveView,
  records,
};

await mkdir(path.dirname(outputPath), { recursive: true });
// Keeps the file readable when opened by hand:
// - two-number arrays (rle runs) fold to `[0, 1]`
// - any list made only of those pairs folds onto one line
// - flat objects holding only numbers (positions, rects, stats) fold to
//   `{ "x": 0.5, "y": 0.18 }`
const jsonNumber = String.raw`-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?`;
function joinFoldedLines(lines) {
  return lines.trim().split(/,?\n\s+/).map((line) => line.replace(/,$/, '')).join(', ');
}
function formatManifestJson(value) {
  return JSON.stringify(value, null, 2)
    .replace(new RegExp(String.raw`\[\n(\s+)(${jsonNumber}),\n\1(${jsonNumber})\n\s+\]`, 'g'), '[$2, $3]')
    .replace(new RegExp(String.raw`\[\n((?:\s+\[${jsonNumber}, ${jsonNumber}\],?\n)+)\s+\]`, 'g'),
      (_, pairs) => `[${joinFoldedLines(pairs)}]`)
    .replace(new RegExp(String.raw`\{\n((?:\s+"[^"\n]+": ${jsonNumber},?\n)+)\s+\}`, 'g'),
      (_, members) => `{ ${joinFoldedLines(members)} }`) + "\n";
}

const manifestJson = formatManifestJson(manifest);
await writeFile(outputPath, manifestJson);

const legacyTextureBytes = Buffer.byteLength(JSON.stringify(records.flatMap((record) => Object.values(record.texture.renders).map((render) => ({
  width: render.width,
  height: render.height,
  cells: render.rle.flatMap(([value, count]) => Array.from({ length: count }, () => textureOpacityByValue[value] ?? 0.05)),
})))));
const rleTextureBytes = Buffer.byteLength(JSON.stringify(records.flatMap((record) => Object.values(record.texture.renders).map((render) => ({
  width: render.width,
  height: render.height,
  encoding: render.encoding,
  rle: render.rle,
})))));
const textureReduction = legacyTextureBytes > 0
  ? ((1 - rleTextureBytes / legacyTextureBytes) * 100).toFixed(1)
  : '0.0';

console.log(`archive manifest written: ${path.relative(root, outputPath)} (${records.length} records, ${Buffer.byteLength(manifestJson)} bytes)`);
console.log(`texture encoding rle4: ${legacyTextureBytes} bytes legacy cells -> ${rleTextureBytes} bytes rle4 (${textureReduction}% smaller)`);
await syncSupabase(semanticRecords, {
  rebuildId,
  generatedAt,
  rebuildMode,
  changedRecordCount: changedRecords,
  layoutEvents,
  regions: archiveView.field.regions,
});
