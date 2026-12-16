import assert from 'node:assert/strict';
import test from 'node:test';

import { changedRecordUrls, indexNowPayload } from '../scripts/indexnow.mjs';
import { INDEXNOW_KEY, SITE_URL } from '../site.config.mjs';

const rec = (slug, contentHash) => ({ slug, contentHash, url: `/records/${slug}/` });
const manifest = (...records) => ({ records });
const url = (p) => new URL(p, SITE_URL).href;

test('nothing changed sends nothing', () => {
  const m = manifest(rec('post1', 'a'), rec('post2', 'b'));
  assert.deepEqual(changedRecordUrls(m, m), []);
});

test('new, edited and removed records are listed, with the home page first', () => {
  const before = manifest(rec('post1', 'a'), rec('post2', 'b'), rec('post3', 'c'));
  const after = manifest(rec('post1', 'a'), rec('post2', 'b2'), rec('post4', 'd'));
  assert.deepEqual(changedRecordUrls(before, after), [
    url('/'),
    url('/records/post2/'),
    url('/records/post3/'),
    url('/records/post4/'),
  ]);
});

test('--all lists every current record', () => {
  const m = manifest(rec('post1', 'a'), rec('post2', 'b'));
  assert.deepEqual(changedRecordUrls(null, m, { all: true }), [url('/'), url('/records/post1/'), url('/records/post2/')]);
});

test('payload names the host and the public key file', () => {
  const payload = indexNowPayload([url('/records/post1/')]);
  assert.equal(payload.host, new URL(SITE_URL).host);
  assert.equal(payload.key, INDEXNOW_KEY);
  assert.equal(payload.keyLocation, url(`/${INDEXNOW_KEY}.txt`));
  assert.deepEqual(payload.urlList, [url('/records/post1/')]);
});
