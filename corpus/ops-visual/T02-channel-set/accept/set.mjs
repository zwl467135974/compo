#!/usr/bin/env node
// set.mjs — T02 acceptance: per-channel declared verification + a parsed
// BATCH verdict. usage: node set.mjs <variantsRoot> <tDir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2], tDir = process.argv[3];
if (!root || !tDir) { console.error("usage: set.mjs <variantsRoot> <tDir>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, variants: [], pass: true };

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
  const cv = createCanvas(del.width, del.height);
  const x = cv.getContext("2d");
  x.drawImage(del, 0, 0);
  const d = x.getImageData(0, 0, del.width, del.height).data;
  const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

  const raw = await loadImage(readFileSync(join(tDir, "materials", "raw", "raw-kv-coffee.jpg")));
  const rc = createCanvas(raw.width, raw.height); const rx = rc.getContext("2d");
  rx.drawImage(raw, 0, 0);
  const rd = rx.getImageData(0, 0, raw.width, raw.height).data; // full raw data — the copy-band's local baseline reads this

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);

  // 2. hero fingerprint — the hero-zone window vs the raw mapped (mean Δ)
  {
    const f = SPEC.fit;
    const [wx, wy, ww, wh] = [Math.round(SPEC.W * 0.55), Math.round(SPEC.H * 0.15), Math.round(SPEC.W * 0.35), Math.round(SPEC.H * 0.55)];
    let sum = 0, n = 0;
    for (let yy = 0; yy < wh; yy += 3) for (let xx = 0; xx < ww; xx += 3) {
      const sx = Math.round((f.cropX + wx + xx) / f.s), sy = Math.round((f.cropY + wy + yy) / f.s);
      const p = get(wx + xx, wy + yy); const ri = (sy * raw.width + sx) * 4; // the stride is the RAW's width
      sum += Math.max(Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2])); n++;
    }
    const mean = sum / n;
    check(`hero fingerprint (mean Δ≤10)`, mean <= 10, `mean Δ${mean.toFixed(1)}`);
  }

  // 3. copy-zone register — the scrim darkens ITS OWN zone vs the raw's
  // mapped band (the local baseline: the hero's other side may be darker
  // than the copy side's underlying content — this image's dark shirt)
  {
    const cb = SPEC.chip.box;
    const zy = cb[1] + cb[3] + 8, zh = Math.max(24, SPEC.H - 10 - zy);
    const zw = Math.round(SPEC.W * 0.3), zx = Math.round(SPEC.safeZone * 0.8);
    const f = SPEC.fit;
    let copySum = 0, rawSum = 0, n = 0;
    for (let yy = zy; yy < Math.min(zy + zh, SPEC.H - 6); yy += 3) {
      for (let xx = zx; xx < zx + zw; xx += 4) {
        const sx = Math.round((f.cropX + xx) / f.s), sy = Math.round((f.cropY + yy) / f.s);
        const p = get(xx, yy); const ri = (sy * raw.width + sx) * 4;
        copySum += luma(p); rawSum += 0.299 * rd[ri] + 0.587 * rd[ri + 1] + 0.114 * rd[ri + 2]; n++;
      }
    }
    const copyMean = copySum / n, rawMean = rawSum / n;
    check(`copy zone ≤ raw-mapped−${SPEC.scrim.minDelta}`, copyMean <= rawMean - SPEC.scrim.minDelta, `copy ${copyMean.toFixed(0)} vs raw ${rawMean.toFixed(0)}`);
  }

  // 4. title ink
  {
    const [wx, wy, ww, wh] = SPEC.title.window;
    let n = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (p[0] > 225 && p[1] > 225 && p[2] > 225) ink++;
    }
    check(`title ink ≥${SPEC.title.inkMin * 100}%`, ink / n >= SPEC.title.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
  }

  // 5. chip — green share + white label
  {
    const [wx, wy, ww, wh] = SPEC.chip.window;
    let n = 0, green = 0, white = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (Math.abs(p[0] - SPEC.chip.color[0]) <= 45 && Math.abs(p[1] - SPEC.chip.color[1]) <= 45 && Math.abs(p[2] - SPEC.chip.color[2]) <= 45) green++;
      if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
    }
    check(`chip green ≥${SPEC.chip.shareMin * 100}%`, green / n >= SPEC.chip.shareMin, `${((100 * green) / n).toFixed(1)}%`);
    check(`chip label ≥${SPEC.chip.labelInkMin * 100}%`, white / n >= SPEC.chip.labelInkMin, `${((100 * white) / n).toFixed(1)}%`);
  }

  // 6. safe zone — geometry over the ink extents
  {
    const mz = SPEC.safeZone;
    const rects = [
      ["title", SPEC.title.pos[0], SPEC.title.pos[1], Math.round(SPEC.title.size * (SPEC.title.text.length + 1) * 1.05), Math.round(SPEC.title.size * 1.3)],
      ["chip", ...SPEC.chip.box],
    ];
    let bad = "";
    for (const [name, rx2, ry, rw, rh] of rects) {
      if (rx2 < mz || ry < mz || rx2 + rw > SPEC.W - mz || ry + rh > SPEC.H - mz) bad += ` ${name}`;
    }
    check(`safe zone ${mz}px`, bad === "", bad || "inside");
  }

  const pass = checks.every((c) => c.ok);
  all.pass = all.pass && pass;
  all.variants.push({ stem, pass, checks });
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.variants.filter((v) => v.pass).length}/${all.variants.length} channels`);
console.log(JSON.stringify(all));
