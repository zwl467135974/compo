#!/usr/bin/env node
// flat.mjs — T02 acceptance: the packaging dieline flat judged as
// print-production geometry. Line clauses measure PRESENCE per step
// along the segment (any hit within the ±3px perpendicular band), not
// an areal share — a solid cut reads ~100%, a dashed crease ~60%, an
// absent line 0%. Bleed samples at +16px outside each cut segment
// (within the declared 18px bleed band) against the segment's kind.
// usage: node flat.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: flat.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "flat-spec.json"), "utf8"));
const { cut, crease, void: VOID, glue, artwork, type } = SPEC;
const OX = SPEC.flat.x, OY = SPEC.flat.y;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const inCv = (xx, yy) => xx >= 0 && yy >= 0 && xx < del.width && yy < del.height;

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims ${del.width}×${del.height}`, del.width === SPEC.canvas.W && del.height === SPEC.canvas.H, `${del.width}×${del.height}`);

const isMagenta = (p) => p[0] > 170 && p[1] < 90 && p[2] > 80 && p[2] < 200;
const isBlue = (p) => p[0] < 100 && p[1] < 130 && p[2] > 170;
const isWhite = (p) => luma(p) >= 230;

// 2. cut ink — solid magenta: present ≥60% of steps along every segment
for (const [i, c] of cut.segments.entries()) {
  const [[x0, y0], [x1, y1]] = c.seg;
  const len = Math.hypot(x1 - x0, y1 - y0);
  const nx = (y1 - y0) / len, ny = -(x1 - x0) / len;
  let steps = 0, hits = 0;
  for (let t = 4; t < len - 4; t += 2) {
    const px = OX + x0 + (x1 - x0) * t / len, py = OY + y0 + (y1 - y0) * t / len;
    let hit = false;
    for (const o of [-2, -1, 0, 1, 2]) {
      const sx = Math.round(px + nx * o), sy = Math.round(py + ny * o);
      if (inCv(sx, sy) && isMagenta(get(sx, sy))) { hit = true; break; }
    }
    steps++; if (hit) hits++;
  }
  check(`cut ${i + 1} solid magenta ≥60%`, steps > 0 && hits / steps >= 0.6, `${((100 * hits) / Math.max(steps, 1)).toFixed(0)}%`);
}

// 3. crease — dashed blue: presence in [30%,85%] per segment
for (const [i, s] of crease.segments.entries()) {
  const [x0, y0, x1, y1] = s;
  const len = Math.hypot(x1 - x0, y1 - y0);
  let steps = 0, hits = 0;
  for (let t = 3; t < len - 3; t += 2) {
    const px = OX + x0 + (x1 - x0) * t / len, py = OY + y0 + (y1 - y0) * t / len;
    let hit = false;
    for (const o of [-2, -1, 0, 1, 2]) {
      const sx = Math.round(px + o * ((y1 - y0) / len)), sy = Math.round(py - o * ((x1 - x0) / len));
      if (inCv(sx, sy) && isBlue(get(sx, sy))) { hit = true; break; }
    }
    steps++; if (hit) hits++;
  }
  const cov = hits / Math.max(steps, 1);
  check(`crease ${i + 1} dashed (blue 30–85%)`, cov >= 0.30 && cov <= 0.85, `${(100 * cov).toFixed(0)}%`);
}

// 4. per-segment bleed at +16px outside (in the 18px bleed band)
for (const [i, c] of cut.segments.entries()) {
  const [[x0, y0], [x1, y1]] = c.seg;
  const len = Math.hypot(x1 - x0, y1 - y0);
  const nx = (y1 - y0) / len, ny = -(x1 - x0) / len;
  let n = 0, ok = 0;
  for (let t = 4; t < len - 4; t += 3) {
    const px = OX + x0 + (x1 - x0) * t / len + nx * 16, py = OY + y0 + (y1 - y0) * t / len + ny * 16;
    const sx = Math.round(px), sy = Math.round(py);
    if (!inCv(sx, sy)) continue;
    n++;
    if (c.kind === "ink" ? !isWhite(get(sx, sy)) : isWhite(get(sx, sy))) ok++;
  }
  check(`bleed ${i + 1} (${c.kind}) ≥85%`, n > 0 && ok / n >= 0.85, `${((100 * ok) / Math.max(n, 1)).toFixed(0)}%`);
}

// 5. void stock — white ≥95% in the declared core (label strip excluded)
{
  const core = VOID.core;
  let n = 0, white = 0;
  for (let yy = core.y; yy < core.y + core.h; yy += 2)
    for (let xx = core.x; xx < core.x + core.w; xx += 2) {
      n++;
      if (isWhite(get(xx, yy))) white++;
    }
  check(`void stock white ≥95%`, white / n >= 0.95, `${((100 * white) / n).toFixed(1)}%`);
}

// 6+7. panel fingerprints — mapped through the declared transform,
// box-averaged over the source block the scale implies (the declared
// transform's resampling, modeled)
for (const [name, a] of Object.entries(artwork)) {
  const img = await loadImage(readFileSync(join(dir, "images", a.file)));
  const rc = createCanvas(img.width, img.height); const rx = rc.getContext("2d");
  rx.drawImage(img, 0, 0);
  const rd = rx.getImageData(0, 0, img.width, img.height).data;
  const sxr = a.srcW / a.t.w, syr = a.srcH / a.t.h;
  const [wx, wy, ww, wh] = a.window;
  let sum = 0, n = 0;
  for (let yy = 0; yy < wh; yy += 3) for (let xx = 0; xx < ww; xx += 3) {
    const cx = (wx + xx - a.t.x) * sxr, cy = (wy + yy - a.t.y) * syr;
    const x0 = Math.max(0, Math.round(cx - sxr / 2)), y0 = Math.max(0, Math.round(cy - syr / 2));
    const x1 = Math.min(img.width, Math.round(cx + sxr / 2)), y1 = Math.min(img.height, Math.round(cy + syr / 2));
    let r = 0, g = 0, b = 0, m = 0;
    for (let by = y0; by < y1; by += 2) for (let bx = x0; bx < x1; bx += 2) {
      const ri = (by * img.width + bx) * 4; r += rd[ri]; g += rd[ri + 1]; b += rd[ri + 2]; m++;
    }
    r /= m; g /= m; b /= m;
    const p = get(wx + xx, wy + yy);
    if (a.invert) sum += Math.abs((255 - luma([r, g, b])) - luma(p));
    else sum += Math.max(Math.abs(p[0] - r), Math.abs(p[1] - g), Math.abs(p[2] - b));
    n++;
  }
  const mean = sum / n;
  check(`${name} fingerprint (${a.invert ? "|Δluma|≤12" : "Δ≤14"})`, a.invert ? mean <= 12 : mean <= 14, `mean ${mean.toFixed(1)}`);
}

// 8. brand + labels ink
{
  const [wx, wy, ww, wh] = type.brand.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] > 225 && p[1] > 225 && p[2] > 225) ink++;
  }
  check(`brand ink ≥5%`, ink / n >= 0.05, `${((100 * ink) / n).toFixed(1)}%`);
}
for (const [i, l] of type.labels.entries()) {
  const [wx, wy, ww, wh] = l.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] < 120 && p[1] < 120 && p[2] < 120) ink++;
  }
  check(`label ${i + 1} ink ≥2%`, ink / n >= 0.02, `${((100 * ink) / n).toFixed(1)}%`);
}

// 9. safe — the brand window inside the front panel inset by type.safe
{
  const f = artwork.front.t, s = type.safe, b = type.brand.window;
  const inside = b[0] >= f.x + s && b[1] >= f.y + s && b[0] + b[2] <= f.x + f.w - s && b[1] + b[3] <= f.y + f.h - s;
  check(`safe ${s}px inside the front panel`, inside, inside ? "inside" : "crosses");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
