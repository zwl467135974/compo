/**
 * Genesis TASK 02 — 《逛街遇见》: the owner's brief as ONE photobashed real
 * photo — two women shopping hand in hand, one of them frozen in shock,
 * ahead of them her boyfriend walking off hand in hand with another woman.
 * Real people, real street, zero model calls: the human photobashing
 * pipeline (the PS masters' own).
 *
 * 工序: 选片(three live CC BY street photos, attribution → credits.json) →
 * 裁切 → u2net 抠图 → 合成 (ground line, relative scale, contact shadows) →
 * 颗粒统一 → probe/目检 验收.
 *
 * The base scene carries the boyfriend + the other woman INSIDE it (a real
 * street photo of a couple walking away hand in hand) — no cutout needed
 * for them; the foreground adds the shocked 小美 and her friend.
 *
 * Run: npx tsx scripts/genesis-meet.ts   (network for the three imports)
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { importAsset } from '../src/assets.js';
import { mlSubjectMatte, layerPngBytes } from '../src/ml-matte.js';

const REPO = resolve(import.meta.dirname, '..');
const DIR = join(REPO, 'demo', 'genesis-meet');
const W = 1600;
const H = 1067;
const MODELS = resolve(REPO, 'models');

const ASSETS = {
  base: {
    url: 'https://upload.wikimedia.org/wikipedia/commons/3/33/Couple_walks_hand_in_hand_as_one_person_reaches_toward_flowers_on_a_street.jpg',
    title: 'Couple walks hand in hand (street base — 他和别的女生)',
    creator: 'Shixart1985', license: 'CC BY 2.0',
    sourcePage: 'https://commons.wikimedia.org/wiki/File:Couple_walks_hand_in_hand_as_one_person_reaches_toward_flowers_on_a_street.jpg',
  },
  shock: {
    url: 'https://upload.wikimedia.org/wikipedia/commons/1/14/Scared_woman_sits_by_window_with_hands_on_face.jpg',
    title: 'Scared woman, hands on face (小美)',
    creator: '(wikimedia)', license: 'CC BY 2.0',
    sourcePage: 'https://commons.wikimedia.org/wiki/File:Scared_woman_sits_by_window_with_hands_on_face.jpg',
  },
  friend: {
    url: 'https://upload.wikimedia.org/wikipedia/commons/3/34/Two_women_walking_on_the_street.jpg',
    title: 'Two women walking on the street (闺蜜 from the pair)',
    creator: '(wikimedia)', license: 'CC BY 2.0',
    sourcePage: 'https://commons.wikimedia.org/wiki/File:Two_women_walking_on_the_street.jpg',
  },
};

let failures = 0;
const ok = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  ${cond ? 'ok' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

async function cropPng(src: string, x0: number, y0: number, x1: number, y1: number): Promise<string> {
  const img = await loadImage(readFileSync(src));
  const w = Math.round(img.width * (x1 - x0));
  const h = Math.round(img.height * (y1 - y0));
  const cv = createCanvas(w, h);
  cv.getContext('2d').drawImage(img, Math.round(img.width * x0), Math.round(img.height * y0), w, h, 0, 0, w, h);
  const p = join(mkdtempSync(join(tmpdir(), 'gen-meet-')), 'crop.png');
  writeFileSync(p, cv.toBuffer('image/png'));
  return p;
}

async function build(): Promise<void> {
  console.log('genesis TASK 02 — demo/genesis-meet《逛街遇见》单张真人合成');
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(join(DIR, 'images'), { recursive: true });
  writeFileSync(join(DIR, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 10, canvas: { width: W, height: H }, layers: [],
  }));
  const op = async (ops: unknown[]): Promise<void> => {
    await applyOps(DIR, ops as never);
  };

  // ---- base: the street + the boyfriend & the other woman walking away ----
  const base = await importAsset({ projectDir: DIR, ...ASSETS.base, layerName: '景·街道与出轨对', maxSide: 1600 });
  // cover-fill: portrait scene scaled to canvas width, banded to keep the
  // couple's walking band mid-frame
  const baseImg = await loadImage(readFileSync(join(DIR, base.file)));
  const coverH = Math.round(W * baseImg.height / baseImg.width);
  const baseY = -Math.round((coverH - H) * 0.62);
  await op([{ op: 'updateLayer', id: base.layerId, patch: { transform: { x: 0, y: baseY, width: W, height: coverH } } }]);
  // a full-canvas shadow sheet sits between the street and the subjects —
  // doc-space painting at 1:1 (no transform → the iso-scale guard passes)
  const shadowPng = sprite(W, H, () => undefined);
  await op([{ op: 'addLayer', layer: { id: 'shadows', kind: 'image', name: '接地阴影' }, imageSource: shadowPng }]);

  // ---- 小美: cropped, matted, foreground-left (the shock) -----------------
  const shock = await importAsset({ projectDir: DIR, ...ASSETS.shock, layerName: '人·小美', maxSide: 1200 });
  const aCrop = await cropPng(join(DIR, shock.file), 0.18, 0.06, 0.82, 0.86);
  await op([{ op: 'replaceImage', id: shock.layerId, source: aCrop }]);
  const aMatte = await mlSubjectMatte(layerPngBytes(DIR, (shock as { file: string }).file), MODELS);
  ok('小美 matte', !!aMatte);
  if (aMatte) {
    const tmp = join(mkdtempSync(join(tmpdir(), 'gen-meet-')), 'a.png');
    writeFileSync(tmp, aMatte.matte);
    await op([{ op: 'setMask', id: shock.layerId, source: tmp }]);
    rmSync(tmp, { force: true });
  }
  const aH = 620;
  const aW = Math.round(aH * 0.58);
  const aX = 170;
  const aY = H - aH + 64; // the frame crops her boots — grounding by crop
  await op([{ op: 'updateLayer', id: shock.layerId, patch: { transform: { x: aX, y: aY, width: aW, height: aH } } }]);

  // ---- 闺蜜: cropped (the brunette from the pair), mid-right --------------
  const friend = await importAsset({ projectDir: DIR, ...ASSETS.friend, layerName: '人·闺蜜', maxSide: 1200 });
  const bCrop = await cropPng(join(DIR, friend.file), 0.42, 0.28, 0.74, 1.0);
  await op([{ op: 'replaceImage', id: friend.layerId, source: bCrop }]);
  const bMatte = await mlSubjectMatte(layerPngBytes(DIR, (friend as { file: string }).file), MODELS);
  ok('闺蜜 matte', !!bMatte);
  if (bMatte) {
    const tmp = join(mkdtempSync(join(tmpdir(), 'gen-meet-')), 'b.png');
    writeFileSync(tmp, bMatte.matte);
    await op([{ op: 'setMask', id: friend.layerId, source: tmp }]);
    rmSync(tmp, { force: true });
  }
  const bH = 700;
  const bW = Math.round(bH * 0.57);
  const bX = aX + aW - 30; // the friends touch — 手牵手的站位
  const bY = H - bH + 46;
  await op([{ op: 'updateLayer', id: friend.layerId, patch: { transform: { x: bX, y: bY, width: bW, height: bH } } }]);

  // ---- contact shadows on a full-canvas sheet between street and subjects
  // (the paint ops refuse sub-1e-6 anisotropy, so a doc-space 1:1 layer is
  // the clean ground for them — base transform rounding breaks the guard)
  const shadowOps: unknown[] = [];
  for (const [cx, cy] of [[aX + aW / 2 - 10, H - 6], [bX + bW / 2 + 6, H - 4]] as const) {
    shadowOps.push({
      op: 'paintProcedural', id: 'shadows', kind: 'glow',
      cx, cy, scale: 96,
      colorA: [8, 10, 14, 0.42], colorB: [8, 10, 14, 0],
    });
  }
  await op(shadowOps);

  // ---- the unifying film grain over everything ----------------------------
  const grainPng = sprite(W, H, () => undefined);
  await op([
    { op: 'addLayer', layer: { id: 'grain', kind: 'image', name: '统一·颗粒' }, imageSource: grainPng },
    { op: 'paintProcedural', id: 'grain', kind: 'grain', seed: 42, colorA: [0, 0, 0, 0], colorB: [30, 34, 44, 0.09] },
  ]);

  // ---- render + acceptance ------------------------------------------------
  const page = await renderProjectPng(loadProject(DIR));
  const page2 = await renderProjectPng(loadProject(DIR));
  ok('byte-reproducible renders', page.equals(page2), `${page.length} bytes`);
  writeFileSync(join(DIR, 'out.png'), page);
  console.log(`  · shipped demo/genesis-meet/out.png (${page.length} bytes)`);

  // the three people/regions are present (local variance per band)
  const { loadImage: li } = await import('@napi-rs/canvas');
  const img = await li(page);
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, W, H).data;
  const bandTones = (x0: number, y0: number, x1: number, y1: number): number => {
    const seen = new Set<number>();
    for (let y = y0; y < y1; y += 4) {
      for (let x = x0; x < x1; x += 4) {
        const p = (y * W + x) * 4;
        seen.add(((d[p] >> 4) << 8) | ((d[p + 1] >> 4) << 4) | (d[p + 2] >> 4));
      }
    }
    return seen.size;
  };
  ok('小美 in frame (foreground-left, rich)', bandTones(aX + 20, aY + 40, aX + aW - 20, aY + aH - 20) > 60);
  ok('闺蜜 in frame (foreground-right, rich)', bandTones(bX + 20, bY + 40, bX + bW - 20, bY + bH - 40) > 60);
  ok('street+couple band mid-frame (rich)', bandTones(700, 200, 1500, 700) > 150);
  // contact shadows: the band right under each subject is darker than the
  // same-height pavement further away
  const lum = (x: number, y: number): number => {
    const p = (y * W + x) * 4;
    return 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2];
  };
  const underA = lum(aX + aW / 2, H - 22);
  const underB = lum(bX + bW / 2, H - 18);
  const awayA = lum(aX + aW / 2 + 260, H - 22);
  ok('contact shadow under 小美', underA < awayA - 4, `${underA.toFixed(0)} vs ${awayA.toFixed(0)}`);
  void underB;
}

function sprite(w: number, h: number, draw: (ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>) => void): string {
  const cv = createCanvas(w, h);
  draw(cv.getContext('2d'));
  const p = join(mkdtempSync(join(tmpdir(), 'gen-meet-')), 's.png');
  writeFileSync(p, cv.toBuffer('image/png'));
  return p;
}

await build();
console.log(failures === 0 ? 'genesis TASK 02: PASS' : `genesis TASK 02: ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
