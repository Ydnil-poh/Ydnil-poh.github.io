// IndexNow pings for Bing, Naver, Yandex and the other engines that share
// the protocol (Google does not take part).
//
// The deploy workflow runs this in two steps around the Cloudflare deploy:
//
//   node scripts/indexnow.mjs plan <list.json> [--all]
//     Before deploying: compare the deployed manifest (still the previous
//     one) with the freshly built public/archive-manifest.json and write
//     the URLs of new, changed and removed records to <list.json>.
//     --all lists every record instead (for a one-off first submission).
//
//   node scripts/indexnow.mjs send <list.json>
//     After deploying: send the list to IndexNow.
//
// Only changed records are sent because the site is rebuilt every night;
// pinging all records each time would look like abuse. A failure here
// never fails the deploy: both modes log a warning and exit 0.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INDEXNOW_KEY, SITE_URL } from '../site.config.mjs';

const ENDPOINT = 'https://api.indexnow.org/indexnow';
const MAX_URLS = 10000;

const absolute = (urlPath) => new URL(urlPath, SITE_URL).href;
const recordPath = (record) => record.url ?? `/records/${record.slug}/`;

// URLs whose content an engine should re-read: records that are new or whose
// content hash changed, plus records that disappeared (so engines learn they
// are gone). The home page is added whenever anything changed.
export function changedRecordUrls(previousManifest, currentManifest, { all = false } = {}) {
  const current = currentManifest?.records ?? [];
  const previousBySlug = new Map((previousManifest?.records ?? []).map((record) => [record.slug, record]));
  const paths = new Set();

  for (const record of current) {
    const before = previousBySlug.get(record.slug);
    if (all || !before || before.contentHash !== record.contentHash) paths.add(recordPath(record));
    previousBySlug.delete(record.slug);
  }
  for (const removed of previousBySlug.values()) paths.add(recordPath(removed));

  if (paths.size === 0) return [];
  return ['/', ...[...paths].sort()].map(absolute).slice(0, MAX_URLS);
}

export function indexNowPayload(urls) {
  const { host } = new URL(SITE_URL);
  return {
    host,
    key: INDEXNOW_KEY,
    keyLocation: absolute(`/${INDEXNOW_KEY}.txt`),
    urlList: urls,
  };
}

async function fetchDeployedManifest() {
  const url = absolute('/archive-manifest.json');
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

async function plan(listPath, { all }) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const current = JSON.parse(await readFile(path.join(root, 'public', 'archive-manifest.json'), 'utf8'));
  let previous = null;
  if (!all) {
    try {
      previous = await fetchDeployedManifest();
    } catch (error) {
      // Without the previous manifest every record would look new; sending
      // nothing is safer than flooding the engines.
      console.warn(`indexnow: previous manifest unavailable, nothing planned (${error.message})`);
      await writeFile(listPath, '[]\n');
      return;
    }
  }
  const urls = changedRecordUrls(previous, current, { all });
  await writeFile(listPath, `${JSON.stringify(urls, null, 2)}\n`);
  console.log(`indexnow: ${urls.length} URL(s) planned${all ? ' (all records)' : ''}`);
}

async function send(listPath) {
  const urls = JSON.parse(await readFile(listPath, 'utf8'));
  if (urls.length === 0) {
    console.log('indexnow: nothing changed, no ping sent');
    return;
  }
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(indexNowPayload(urls)),
  });
  // 200 and 202 both mean accepted; 202 while the key file is still being checked.
  if (response.ok) console.log(`indexnow: sent ${urls.length} URL(s), status ${response.status}`);
  else console.warn(`indexnow: ping not accepted, status ${response.status} ${await response.text()}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [mode, listPath] = process.argv.slice(2);
  const all = process.argv.includes('--all');
  try {
    if (!listPath || (mode !== 'plan' && mode !== 'send')) {
      throw new Error('usage: node scripts/indexnow.mjs plan|send <list.json> [--all]');
    }
    await (mode === 'plan' ? plan(listPath, { all }) : send(listPath));
  } catch (error) {
    console.warn(`indexnow: skipped (${error.message})`);
  }
}
