/**
 * The Genesis asset pipeline — offline units (license normalization, raster
 * sniffing, cache paths, credits merge, response parsers) against fixture
 * payloads, plus a live Openverse round-trip gated behind COMPO_LIVE_ASSETS=1
 * (network tests don't gate; the search APIs are third parties).
 * Run: npx tsx test/assets.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normalizeOpenverseLicense, normalizeWikimediaLicense, parseOpenverse, parseWikimedia,
  sniffRaster, cachePathFor, importAsset,
} from '../src/assets.js';

const OV_BODY = {
  results: [
    { id: 'a1', title: 'carrot', url: 'https://x.example/c.png', thumbnail: 'https://x.example/t.png',
      foreign_landing_url: 'https://x.example/page', license: 'cc0', license_version: '1.0',
      creator: 'ann', width: 1600, height: 900 },
    { id: 'a2', title: 'tiny', url: 'https://x.example/t2.png', license: 'cc0', creator: '',
      width: 50, height: 40 },
    { id: 'a3', title: 'nc', url: 'https://x.example/n.png', license: 'by-nc', creator: 'x',
      width: 4000, height: 4000 },
  ],
};

const WM_BODY = {
  query: { pages: {
    p1: { pageid: 11, title: 'File:radish.png', imageinfo: [{ url: 'https://upload.example/r.png',
      thumburl: 'https://upload.example/r320.png', width: 2000, height: 1200,
      descriptionurl: 'https://commons.example/r', extmetadata: {
        LicenseShortName: { value: 'CC0' }, Artist: { value: '<b>bo</b>' } } }] },
    p2: { pageid: 12, title: 'File:nd.png', imageinfo: [{ url: 'https://upload.example/n.png',
      width: 3000, height: 3000, extmetadata: { LicenseShortName: { value: 'CC BY-ND 4.0' } } }] },
  } },
};

test('license normalization — free tiers pass, ND/NC refused', () => {
  assert.deepEqual(normalizeOpenverseLicense('cc0'), { tag: 'CC0 1.0', free: true });
  assert.deepEqual(normalizeOpenverseLicense('pdm'), { tag: 'Public Domain Mark 1.0', free: true });
  assert.equal(normalizeOpenverseLicense('by', '3.0').tag, 'CC BY 3.0');
  assert.equal(normalizeOpenverseLicense('by-nc').free, false);
  assert.equal(normalizeOpenverseLicense('by-nd').free, false);
  assert.equal(normalizeWikimediaLicense('CC0').free, true);
  assert.equal(normalizeWikimediaLicense('Public domain').free, true);
  assert.equal(normalizeWikimediaLicense('CC BY-ND 4.0').free, false);
  assert.equal(normalizeWikimediaLicense('Attribution 2.5').tag, 'CC BY 2.5');
  assert.equal(normalizeWikimediaLicense('').free, false);
});

test('parsers — min-size + free-license filters, HTML stripped from credits', () => {
  const hits = parseOpenverse(OV_BODY, { minW: 1000, minH: 500 });
  assert.deepEqual(hits.map((h) => h.id), ['a1']);
  assert.equal(hits[0].license, 'CC0 1.0');
  const wm = parseWikimedia(WM_BODY, { minW: 1000, minH: 500 });
  assert.deepEqual(wm.map((h) => h.id), ['11']);
  assert.equal(wm[0].creator, 'bo');
  assert.equal(wm[0].license, 'Public domain');
});

test('raster sniffing — magic bytes only', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]);
  assert.equal(sniffRaster(png), 'png');
  assert.equal(sniffRaster(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpeg');
  assert.equal(sniffRaster(Buffer.from('GIF89a....')), 'gif');
  assert.equal(sniffRaster(Buffer.from('RIFF....WEBP')), 'webp');
  assert.equal(sniffRaster(Buffer.from('<html><body>err</body></html>')), null);
  assert.equal(sniffRaster(Buffer.alloc(4)), null);
});

test('cache paths — url-keyed, query stripped, deterministic', () => {
  const a = cachePathFor('https://x.example/c.png?token=1');
  const b = cachePathFor('https://x.example/c.png');
  assert.equal(a, b);
  assert.match(a, /\.png$/);
});

test('importAsset — offline path: cache reuse + credits.json recorded + layer added', async () => {
  const proj = mkdtempSync(join(tmpdir(), 'compo-assets-'));
  try {
    // a 2×2 opaque png staged as the "downloaded" cache entry (real bytes —
    // a hand-hexed stream leaves the skia decoder crashed at exit)
    const { createCanvas } = await import('@napi-rs/canvas');
    const cv = createCanvas(2, 2);
    const ctx2d = cv.getContext('2d');
    ctx2d.fillStyle = '#f00';
    ctx2d.fillRect(0, 0, 2, 2);
    const png = cv.toBuffer('image/png');
    writeFileSync(cachePathFor('https://x.example/px.png'), png);
    // minimal manifest for applyOps
    writeFileSync(join(proj, 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 10, canvas: { width: 8, height: 8 }, layers: [],
    }));
    const r = await importAsset({
      projectDir: proj, url: 'https://x.example/px.png',
      title: 'px', creator: 'ann', license: 'CC0 1.0', sourcePage: 'https://x.example/px',
    });
    assert.equal(r.fromCache, true);
    assert.equal(r.width, 2);
    const credits = JSON.parse(readFileSync(join(proj, 'credits.json'), 'utf8'));
    assert.equal(credits.length, 1);
    assert.equal(credits[0].license, 'CC0 1.0');
    assert.equal(credits[0].file, `images/${r.layerId}.png`);
    const m = JSON.parse(readFileSync(join(proj, 'manifest.json'), 'utf8'));
    assert.equal(m.layers.length, 1);
    assert.equal(m.layers[0].id, r.layerId);
    // second import of the same url: suffixed layer id, second credit entry
    const r2 = await importAsset({ projectDir: proj, url: 'https://x.example/px.png', title: 'px' });
    assert.notEqual(r2.layerId, r.layerId);
    const credits2 = JSON.parse(readFileSync(join(proj, 'credits.json'), 'utf8'));
    assert.equal(credits2.length, 2);
  } finally {
    rmSync(proj, { recursive: true, force: true });
  }
});

test('live openverse round-trip (COMPO_LIVE_ASSETS=1 only)', { skip: !process.env.COMPO_LIVE_ASSETS }, async () => {
  const { searchAssets } = await import('../src/assets.js');
  const hits = await searchAssets({ query: 'carrot white background', license: 'cc0', count: 4 });
  assert.ok(hits.length >= 1, 'openverse should return at least one cc0 hit');
  assert.ok(hits.every((h) => /^https?:\/\//.test(h.url)));
});
