#!/usr/bin/env node
// ab.mjs — T05 acceptance: per-variant declared verification + a parsed
// BATCH verdict. usage: node ab.mjs <variantsRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: ab.mjs <variantsRoot>"); process.exit(2); }
const RAWPATH = join(root, "..", "raw-src.jpg");
const raw = await loadImage(readFileSync(RAWPATH));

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

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });

  // 1. dims
  check(`dims 1920×1080`, del.width === 1920 && del.height === 1080, `${del.width}×${del.height}`);

  // 2. subject fingerprint (shirt) + cutout proof
  {
    const S = SPEC.subject;
    const rc = createCanvas(S.w, S.h); const rx = rc.getContext("2d");
    rx.drawImage(raw, 0, 0, S.w, S.h);
    const rd = rx.getImageData(0, 0, S.w, S.h).data;
    const rget = (xx, yy) => { const i = (yy * S.w + xx) * 4; return [rd[i], rd[i + 1], rd[i + 2]]; };
    const [sx, sy] = [560, 2150]; // the declared shirt source window (raw px)
    const dmaxv = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    let diff = 0;
    for (let j = 30; j < 170; j += 4) for (let i = 30; i < 170; i += 4) {
      // interior only; FINAL px maps to the scaled raw canvas at (fx−S.x, fy−S.y)
      const fx = S.x + Math.round((sx + i) * S.scale), fy = S.y + Math.round((sy + j) * S.scale);
      if (fx >= del.width || fy >= del.height) continue;
      diff = Math.max(diff, dmaxv(get(fx, fy), rget(fx - S.x, fy - S.y)));
    }
    check(`subject fingerprint (Δ≤18)`, diff <= 18, `Δ${diff.toFixed(0)}`);
    let sum = 0, n = 0;
    for (let yy = 215; yy < 239; yy++) for (let xx = 1320; xx < 1350; xx++) { sum += luma(get(xx, yy)); n++; }
    check(`cutout proof ≤120`, sum / n <= 120, `${(sum / n).toFixed(0)}`);
  }

  // 3. constant line
  const inkAt = ([wx, wy, ww, wh], thr) => {
    let n = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (p[0] > thr && p[1] > thr && p[2] > thr) ink++;
    }
    return ink / n;
  };
  check(`L1 ink ≥${SPEC.l1.inkMin * 100}%`, inkAt(SPEC.l1.window, 210) >= SPEC.l1.inkMin, `${(inkAt(SPEC.l1.window, 210) * 100).toFixed(1)}%`);

  // 4. L2 band ink + 5. accent presence
  {
    const [wx, wy, ww, wh] = SPEC.band.box;
    let n = 0, ink = 0, accent = 0;
    const isAccent = (p) => Math.abs(p[0] - SPEC.band.accent[0]) <= 45 && Math.abs(p[1] - SPEC.band.accent[1]) <= 45 && Math.abs(p[2] - SPEC.band.accent[2]) <= 45;
    for (let yy = wy; yy < wy + wh; yy += 2) for (let xx = wx; xx < wx + ww; xx += 2) {
      const p = get(xx, yy); n++;
      if ((p[0] > 205 && p[1] > 205 && p[2] > 205) || isAccent(p)) ink++; // two-tone titles count as title ink
      if (isAccent(p)) accent++;
    }
    check(`L2 ink ≥${SPEC.band.inkMin * 100}%`, ink / n >= SPEC.band.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
    if (SPEC.band.accentMin > 0) check(`accent ≥${SPEC.band.accentMin * 100}%`, accent / n >= SPEC.band.accentMin, `${((100 * accent) / n).toFixed(2)}%`);
    else check("accent via device clauses (band-accent skipped, declared)", true, "");
  }

  // 6. device
  if (SPEC.device && SPEC.device.kind !== "none") {
    const [wx, wy, ww, wh] = SPEC.device.box;
    let n = 0, dev = 0, dark = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (Math.abs(p[0] - SPEC.device.color[0]) <= 45 && Math.abs(p[1] - SPEC.device.color[1]) <= 45 && Math.abs(p[2] - SPEC.device.color[2]) <= 45) dev++;
      if (luma(p) <= 70) dark++;
    }
    check(`device ${SPEC.device.kind} ≥${SPEC.device.shareMin * 100}%`, dev / n >= SPEC.device.shareMin, `${((100 * dev) / n).toFixed(1)}%`);
    if (SPEC.device.label) check(`device label ≥${SPEC.device.inkMin * 100}%`, dark / n >= SPEC.device.inkMin, `${((100 * dark) / n).toFixed(1)}%`);
  }

  // 7. safe zone — geometry over the declared boxes
  {
    const mz = SPEC.safeZone;
    const rects = [["l1", 130, 320, 700, 84]];
    SPEC.segments.forEach((s2) => rects.push(["seg", s2.pos[0], s2.pos[1], Math.round(s2.size * (s2.text.length + 1) * 1.2), Math.round(s2.size * 1.3)]));
    if (SPEC.device && SPEC.device.kind !== "none") rects.push(["device", ...SPEC.device.box]);
    let bad = "";
    for (const [name, rx2, ry, rw, rh] of rects) {
      if (rx2 < mz || ry < mz || rx2 + rw > 1920 - mz || ry + rh > 1080 - mz) bad += ` ${name}@${rx2},${ry}`;
    }
    check(`safe zone ${mz}px`, bad === "", bad || "inside");
  }

  const pass = checks.every((c) => c.ok);
  all.pass = all.pass && pass;
  all.variants.push({ stem, pass, checks });
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.variants.filter((v) => v.pass).length}/${all.variants.length} variants`);
console.log(JSON.stringify(all));
