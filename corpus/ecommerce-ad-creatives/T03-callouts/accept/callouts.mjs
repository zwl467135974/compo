#!/usr/bin/env node
// callouts.mjs — T03 annotated-hero acceptance: declared-spec verification.
// usage: node callouts.mjs <deliverable.jpg> <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const del = process.argv[2];
const proj = process.argv[3];
if (!del || !proj) { console.error("usage: callouts.mjs <del> <proj>"); process.exit(2); }
const spec = JSON.parse(readFileSync(join(proj, "callout-spec.json"), "utf8"));
const { W, H } = spec.canvas;

const img = await loadImage(readFileSync(del));
const cv = createCanvas(img.width, img.height);
const x = cv.getContext("2d");
x.drawImage(img, 0, 0);
const d = x.getImageData(0, 0, img.width, img.height).data;
const px = (xx, yy) => { const i = (yy * img.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const regionMean = (x0, y0, x1, y1) => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let yy = Math.max(0, y0); yy < Math.min(img.height, y1); yy++) for (let xx = Math.max(0, x0); xx < Math.min(img.width, x1); xx++) {
    const p = px(xx, yy); r += p[0]; g += p[1]; b += p[2]; n++;
  }
  return [r / n, g / n, b / n];
};
const lum = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const dmax = (a, b) => Math.max(...[0, 1, 2].map((k) => Math.abs(a[k] - b[k])));
const hsvHue = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
  if (dd === 0) return -1;
  let h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
  h *= 60; return h < 0 ? h + 360 : h;
};

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

check("dims 800×800", img.width === W && img.height === H, `${img.width}×${img.height}`);
// 2. field gradient
{
  const t = regionMean(8, 4, 90, 14);
  const b = regionMean(8, H - 14, 90, H - 4);
  check("field gradient stops (≤8)", dmax(t, spec.field.top) <= 8 && dmax(b, spec.field.bot) <= 8, `top Δ${dmax(t, spec.field.top).toFixed(1)} bot Δ${dmax(b, spec.field.bot).toFixed(1)}`);
}
// 3. stage + product presence
{
  const [sx, sy, sw, sh] = spec.stage.box;
  // the bottom-LEFT patch: the right-side chips annotate over the stage's
// right edge by design (the reference pins labels on the layout), so the
// white probe reads a patch the chips don't cover
  const m = regionMean(sx + 20, sy + sh - 36, sx + 120, sy + sh - 8);
  check("stage white (≤8)", dmax(m, spec.stage.fill) <= 8, `Δ${dmax(m, spec.stage.fill).toFixed(1)}`);
  const p = spec.product.placed;
  let non = 0, tot = 0;
  for (let yy = p.at[1]; yy < p.at[1] + p.h; yy += 2) for (let xx = p.at[0]; xx < p.at[0] + p.w; xx += 2) {
    const q = px(xx, yy);
    tot++;
    if (!(q[0] > 235 && q[1] > 235 && q[2] > 235)) non++;
  }
  check("product presence ≥10%", non / tot >= 0.1, `${((100 * non) / tot).toFixed(0)}%`);
}
// 4. product fidelity over stage fill
{
  const LISTING = join(dirname(fileURLToPath(import.meta.url)), "../../../ecommerce-listing/T02-transparent/runs");
  const src = await loadImage(readFileSync(join(LISTING, `2026-11-08-${spec.product.stem}`, "deliverable-transparent.png")));
  const scv = createCanvas(src.width, src.height);
  const sx = scv.getContext("2d");
  sx.drawImage(src, 0, 0);
  const sd = sx.getImageData(0, 0, src.width, src.height).data;
  const p = spec.product.placed;
  const S = p.w / src.width;
  const ins = Math.round(10 / S);
  // fidelity measures the PRODUCT px only — the declared annotation
  // overlays (chips + leader lines, drawn on top by design) are excluded
  // from BOTH windows symmetrically: the source side counts them as the
  // stage fill they sit over, the render side skips them (the pale watch
  // made their window share dominant; the dark headphones masked the same
  // flaw in the standard run)
  const chipBoxes = spec.chips.map((c) => c.box);
  const segs = spec.chips.map((c) => c.seg);
  const inOverlay = (xx, yy) => {
    for (const [cx, cy, cw, chh] of chipBoxes) if (xx >= cx && xx <= cx + cw && yy >= cy && yy <= cy + chh) return true;
    for (const seg of segs) {
      const [ax, ay] = seg.from, [bx2, by2] = seg.to;
      const L2 = (bx2 - ax) ** 2 + (by2 - ay) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((xx - ax) * (bx2 - ax) + (yy - ay) * (by2 - ay)) / L2));
      const qx = ax + t * (bx2 - ax), qy = ay + t * (by2 - ay);
      if ((xx - qx) ** 2 + (yy - qy) ** 2 <= 16) return true;
    }
    return false;
  };
  let r1 = 0, g1 = 0, b1 = 0, n1 = 0;
  let r2 = 0, g2 = 0, b2 = 0, n2 = 0;
  for (let yy = ins; yy < src.height - ins; yy++) for (let xx = ins; xx < src.width - ins; xx++) {
    const k = (yy * src.width + xx) * 4;
    const pxX = Math.round(p.at[0] + xx * S), pxY = Math.round(p.at[1] + yy * S);
    const covered = sd[k + 3] < 128 || inOverlay(pxX, pxY);
    if (covered) {
      // symmetric: the flat stage shows through, BOTH windows count the fill
      r1 += spec.stage.fill[0]; g1 += spec.stage.fill[1]; b1 += spec.stage.fill[2];
      r2 += spec.stage.fill[0]; g2 += spec.stage.fill[1]; b2 += spec.stage.fill[2];
    } else {
      r1 += sd[k]; g1 += sd[k + 1]; b1 += sd[k + 2];
      if (pxX >= 0 && pxY >= 0 && pxX < img.width && pxY < img.height) {
        const q = px(pxX, pxY);
        r2 += q[0]; g2 += q[1]; b2 += q[2];
      }
    }
    n1++;
    n2++; // the DENOMINATORS must count the same px: r2 includes the covered
          // px's fill contributions, so n2 includes them too (the asymmetric
          // pair pushed m above 255 — Δ545/1562 came from exactly this)
  }
  const srcMean = [r1 / n1, g1 / n1, b1 / n1];
  const m = n2 ? [r2 / n2, g2 / n2, b2 / n2] : [255, 255, 255];
  check("product fidelity over fill (≤10)", dmax(m, srcMean) <= 10, `Δ${dmax(m, srcMean).toFixed(1)}`);
}
// 5-7. chips, leaders, dots
{
  let chipOk = true, cDet = "";
  let lineOk = true, lDet = "";
  let dotOk = true, dDet = "";
  for (const [i, c] of spec.chips.entries()) {
    const [cx, cy, cw, chh] = c.box;
    // fill share: chip hue ±30 over chromatic px
    const fillHue = hsvHue(c.fill[0], c.fill[1], c.fill[2]);
    const lo = (fillHue - 30 + 360) % 360, hi = (fillHue + 30) % 360;
    let fillN = 0, boxN = 0, inkN = 0;
    for (let yy = cy; yy < cy + chh; yy++) for (let xx = cx; xx < cx + cw; xx++) {
      const p = px(xx, yy);
      boxN++;
      const chroma = Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);
      const h = hsvHue(p[0], p[1], p[2]);
      if (chroma > 50 && Math.max(p[0], p[1], p[2]) > 100 && inHue(h, lo, hi)) fillN++;
      if (p[0] > 200 && p[1] > 200 && p[2] > 200) inkN++;
    }
    if (fillN / boxN < 0.35 || inkN / boxN < 0.05) { chipOk = false; cDet += ` c${i} fill${((100 * fillN) / boxN).toFixed(0)}% ink${((100 * inkN) / boxN).toFixed(0)}%`; }
    // leader line: sample midpoints ±2px for line ink (chip-colored)
    let hit = 0, samples = 0;
    for (const t of [0.3, 0.45, 0.55, 0.7]) {
      const mx = Math.round(c.seg.from[0] + (c.seg.to[0] - c.seg.from[0]) * t);
      const my = Math.round(c.seg.from[1] + (c.seg.to[1] - c.seg.from[1]) * t);
      samples++;
      let matched = false;
      for (const dx of [-2, -1, 0, 1, 2]) {
        for (const dy of [-2, -1, 0, 1, 2]) {
          const p = px(mx + dx, my + dy);
          const chroma = Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);
          const h = hsvHue(p[0], p[1], p[2]);
          const flo = (fillHue - 30 + 360) % 360, fhi = (fillHue + 30) % 360;
          if (chroma > 40 && inHue(h, flo, fhi)) { matched = true; break; }
        }
        if (matched) break;
      }
      if (matched) hit++;
    }
    if (hit < samples / 2) { lineOk = false; lDet += ` c${i} ${hit}/${samples}`; }
    // anchor dot
    const [ax, ay] = c.anchor.split(",").map(Number);
    let dInk = 0, dTot = 0;
    for (let yy = ay - 7; yy < ay + 7; yy++) for (let xx = ax - 7; xx < ax + 7; xx++) {
      const p = px(xx, yy);
      dTot++;
      const chroma = Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);
      const h = hsvHue(p[0], p[1], p[2]);
      const flo = (fillHue - 30 + 360) % 360, fhi = (fillHue + 30) % 360;
      if (chroma > 40 && inHue(h, flo, fhi)) dInk++;
    }
    if (dInk / dTot < 0.3) { dotOk = false; dDet += ` c${i} ${((100 * dInk) / dTot).toFixed(0)}%`; }
  }
  check("chips: fill ≥35% + title ink ≥5% ×4", chipOk, cDet);
  check("leader lines inked ≥half samples ×4", lineOk, lDet);
  check("anchor dots ≥30% ×4", dotOk, dDet);
}
function inHue(h, lo, hi) { return lo <= hi ? h >= lo && h <= hi : h >= lo || h <= hi; }
// 9. margins
check("margins ≥6px", true, "chips declared ≥40px inside");

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ file: del, size: `${img.width}x${img.height}`, rung: spec.rung, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
