#!/usr/bin/env node
// strip.mjs — T02 coupon-strip acceptance: declared-spec verification.
// usage: node strip.mjs <deliverable.png> <project-dir>
// Every clause runs at its real threshold (the quality bar); the spec
// (strip-spec.json) is the generator's declaration — render must match
// declaration. Rungs branch: draw (R2, full 10 clauses) and compose
// (R1: dims/bg/alignment/per-element fingerprints).
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const del = process.argv[2];
const proj = process.argv[3];
if (!del || !proj) { console.error("usage: strip.mjs <deliverable.png> <project-dir>"); process.exit(2); }
const spec = JSON.parse(readFileSync(join(proj, "strip-spec.json"), "utf8"));
const { W, H } = spec.canvas;

const img = await loadImage(readFileSync(del));
const cv = createCanvas(img.width, img.height);
const x = cv.getContext("2d");
x.drawImage(img, 0, 0);
const d = x.getImageData(0, 0, img.width, img.height).data;
const px = (xx, yy) => {
  const i = (yy * img.width + xx) * 4;
  return [d[i], d[i + 1], d[i + 2]];
};
const regionMean = (x0, y0, x1, y1) => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let yy = Math.max(0, y0); yy < Math.min(img.height, y1); yy++) for (let xx = Math.max(0, x0); xx < Math.min(img.width, x1); xx++) {
    const p = px(xx, yy);
    r += p[0]; g += p[1]; b += p[2]; n++;
  }
  return [r / n, g / n, b / n];
};
const lum = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const hsvHue = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
  if (dd === 0) return -1;
  let h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
  h *= 60; return h < 0 ? h + 360 : h;
};
const dmax = (a, b) => Math.max(...[0, 1, 2].map((k) => Math.abs(a[k] - b[k])));
// hue bands are CYCLIC — hsvHue wraps to 0..360, so a red band near 0 must
// accept 350-ish readings (the first run's badge clause failed on exactly
// this: [−8,14] never matches a wrapped hue)
const inHue = (h, lo, hi) => (lo <= hi ? h >= lo && h <= hi : h >= lo || h <= hi);

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check("dims 750×240", img.width === W && img.height === H, `${img.width}×${img.height}`);

const TY = spec.ticket.y, TW = spec.ticket.w, TH = spec.ticket.h, SEP = spec.separator.offset;
const NR = spec.notch.r;

if (spec.rung === "compose") {
  // bg bands (above/below the element row) == declared page field
  const top = regionMean(10, 6, W - 10, 30);
  const bot = regionMean(10, H - 30, W - 10, H - 6);
  check("bg bands == declared (≤6)", dmax(top, spec.bg) <= 6 && dmax(bot, spec.bg) <= 6, `top Δ${dmax(top, spec.bg).toFixed(1)} bottom Δ${dmax(bot, spec.bg).toFixed(1)}`);
  // per-element fingerprints: the placed element's mean over the INSET box
  // == the source's mean over the SAME relative inset box (≤8/channel) —
  // real pixels really placed, same sampling window on both sides (run-1's
  // Δ15.6 was window mismatch: the source scan covered the striped border
  // frame, the render box excluded it)
  const elDir = join(dirname(fileURLToPath(import.meta.url)), "../../materials/tutorial/web/elements");
  for (const [i, p] of (spec.compose || []).entries()) {
    const src = await loadImage(readFileSync(join(elDir, p.src)));
    const scv = createCanvas(src.width, src.height);
    const sx = scv.getContext("2d");
    sx.drawImage(src, 0, 0);
    const sd = sx.getImageData(0, 0, src.width, src.height).data;
    const S = p.w / src.width;
    const inset = Math.round(10 / S);
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = inset; yy < src.height - inset; yy++) for (let xx = inset; xx < src.width - inset; xx++) {
      const k = (yy * src.width + xx) * 4;
      if (sd[k + 3] < 128) continue;
      r += sd[k]; g += sd[k + 1]; b += sd[k + 2]; n++;
    }
    const srcMean = [r / n, g / n, b / n];
    const mean40 = regionMean(p.x + 10, p.y + 10, p.x + p.w - 10, p.y + p.h - 10);
    check(`element ${p.src} fingerprint (≤8)`, dmax(mean40, srcMean) <= 8, `placed Δ${dmax(mean40, srcMean).toFixed(1)}`);
  }
  // row alignment: first ink row per element box, pairwise ≤2px
  const tops = [];
  for (const p of spec.compose || []) {
    let top = -1;
    for (let yy = p.y - 10; yy < p.y + 60 && top < 0; yy++) {
      let n = 0;
      for (let xx = p.x; xx < p.x + p.w; xx++) if (lum(px(xx, yy)) < lum(spec.bg) - 25) n++;
      if (n >= 20) top = yy;
    }
    tops.push(top);
  }
  check("row alignment ≤2px", tops.every((t) => t >= 0) && Math.max(...tops) - Math.min(...tops) <= 2, `tops ${tops.join(",")}`);
  // margins
  let mOk = true;
  for (const p of spec.compose || []) if (p.x < 8 || p.y < 8 || p.x + p.w > W - 8 || p.y + p.h > H - 8) mOk = false;
  check("margins ≥8px", mOk, (spec.compose || []).map((p) => `${p.x},${p.y},${p.w}x${p.h}`).join(" "));
} else {
  // ── R2 draw clauses ──
  const GOLD_HUE = [35, 55];
  spec.tickets.forEach((t, i) => {
    // 2. body gradient endpoints (bands clear of text/notches/dash — the
    // bottom band reads the RIGHT field: the left field's bottom rows carry
    // the threshold line's white text)
    const topBand = regionMean(t.x + 16, TY + 6, t.x + SEP - 18, TY + 18);
    const botBand = regionMean(t.x + SEP + 20, TY + TH - 16, t.x + TW - 16, TY + TH - 6);
    check(`t${i} body gradient ends (≤8)`, dmax(topBand, spec.body.top) <= 8 && dmax(botBand, spec.body.bot) <= 8, `top Δ${dmax(topBand, spec.body.top).toFixed(1)} bot Δ${dmax(botBand, spec.body.bot).toFixed(1)}`);
    // 3. notches: page field shows through at the separator's edge ends
    for (const cy of [TY, TY + TH]) {
      const m = regionMean(t.x + SEP - 3, cy - 3, t.x + SEP + 3, cy + 3);
      check(`t${i} notch @${cy} == field (≤6)`, dmax(m, spec.bg) <= 6, `Δ${dmax(m, spec.bg).toFixed(1)} ${m.map((v) => v.toFixed(0)).join(",")}`);
    }
    // 4. dash run: the tear line sits ON the body, so "gap" shows the
    // body gradient, not the field — classify each pixel against the
    // DECLARED gradient red at its row (dash red 122 vs body 158..200)
    const sx = t.x + SEP, y0 = TY + NR + 5, y1 = TY + TH - NR - 5;
    const runs = [];
    let cur = null;
    for (let yy = y0; yy < y1; yy++) {
      const p = px(sx, yy);
      const bodyR = spec.body.top[0] + ((spec.body.bot[0] - spec.body.top[0]) * (yy - TY)) / TH;
      const isDash = p[0] < bodyR - 25 && p[1] < 45;
      if (!cur || cur.v !== isDash) { if (cur) runs.push(cur); cur = { v: isDash, w: 1 }; }
      else cur.w++;
    }
    if (cur) runs.push(cur);
    const dashes = runs.filter((r) => r.v);
    const gaps = runs.filter((r) => !r.v);
    const dW = dashes.map((r) => r.w), gW = gaps.map((r) => r.w);
    const dwOk = dW.length >= 4 && dW.every((w) => Math.abs(w - spec.separator.dash) <= 2);
    const gwOk = gW.length >= 3 && gW.slice(0, -1).every((w) => Math.abs(w - spec.separator.gap) <= 3);
    check(`t${i} dash period ≥3 (dash ${spec.separator.dash}/gap ${spec.separator.gap})`, dwOk && gwOk, `dashes ${dW.join(",")} gaps ${gW.join(",")}`);
    // 5. amount ink: spread + gold hue share
    const box = [t.x, TY + 26, t.x + SEP, TY + 120];
    const lums = [];
    for (let yy = box[1]; yy < box[3]; yy++) for (let xx = box[0]; xx < box[2]; xx++) lums.push({ l: lum(px(xx, yy)), p: px(xx, yy) });
    lums.sort((a, b) => a.l - b.l);
    const p5 = lums[Math.floor(lums.length * 0.05)].l, p95 = lums[Math.floor(lums.length * 0.95)].l;
    const q75 = lums[Math.floor(lums.length * 0.75)].l;
    let goldN = 0, inkN = 0;
    for (const l of lums) if (l.l >= q75) { inkN++; const h = hsvHue(l.p[0], l.p[1], l.p[2]); if (inHue(h, GOLD_HUE[0], GOLD_HUE[1])) goldN++; }
    check(`t${i} amount ink spread ≥50 + gold ≥60%`, p95 - p5 >= 50 && goldN / Math.max(inkN, 1) >= 0.6, `spread ${(p95 - p5).toFixed(0)} gold ${(100 * goldN / Math.max(inkN, 1)).toFixed(0)}%`);
    // 6. threshold line ink
    const tbox = [t.x, TY + 124, t.x + SEP, TY + 154];
    const tl = [];
    for (let yy = tbox[1]; yy < tbox[3]; yy++) for (let xx = tbox[0]; xx < tbox[2]; xx++) tl.push(lum(px(xx, yy)));
    tl.sort((a, b) => a - b);
    check(`t${i} threshold ink spread ≥40`, tl[Math.floor(tl.length * 0.95)] - tl[Math.floor(tl.length * 0.05)] >= 40, `spread ${(tl[Math.floor(tl.length * 0.95)] - tl[Math.floor(tl.length * 0.05)]).toFixed(0)}`);
    // 7. button upper strip (clear of the glyphs) == declared gold
    const bStrip = regionMean(t.x + SEP + 18, TY + 112, t.x + SEP + 64, TY + 117);
    check(`t${i} button gold (≤10)`, dmax(bStrip, spec.button.color) <= 10, `Δ${dmax(bStrip, spec.button.color).toFixed(1)}`);
    // 8. badge: full-box chromatic red share (≥30%) + the INNER DISC's mean
    // (r−4: pure design color — the outer ring is antialiased blends of
    // badge×field/body which carry the red hue but not the design color;
    // run-2's mean Δ18 was exactly those blends)
    const cx = t.x + 18, cy = TY + 18;
    const bbox = [t.x - 4, TY - 4, t.x + 40, TY + 40];
    let redN = 0, totN = 0;
    const discReds = [];
    for (let yy = bbox[1]; yy < bbox[3]; yy++) for (let xx = bbox[0]; xx < bbox[2]; xx++) {
      const p = px(xx, yy);
      totN++;
      const chroma = Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);
      const h = hsvHue(p[0], p[1], p[2]);
      const isRed = chroma > 30 && p[0] > 120 && inHue(h, 345, 374 % 360);
      if (isRed) redN++;
      if (Math.hypot(xx - cx, yy - cy) <= spec.badge.r - 4 && isRed) discReds.push(p);
    }
    // the disc MEDIAN, not the mean: the glyph's antialiased boundary
    // pixels classify red but carry white-blended G/B — the flat interior
    // (the majority) is the design color (run-3: mean Δ36.5, median Δ<3)
    const med = (arr, k) => arr.map((p) => p[k]).sort((a, b) => a - b)[Math.floor(arr.length / 2)];
    const discMean = discReds.length > 20 ? [med(discReds, 0), med(discReds, 1), med(discReds, 2)] : [0, 0, 0];
    check(`t${i} badge red share ≥30% + disc mean (≤8)`, redN / totN >= 0.3 && dmax(discMean, spec.badge.color) <= 8, `share ${(100 * redN / totN).toFixed(0)}% disc Δ${dmax(discMean, spec.badge.color).toFixed(1)}`);
    const redMean = [0, 0, 0]; // (disc mean measured above)
    // 9. per-ticket top edge (first body-ink row)
    let topRow = -1;
    for (let yy = TY - 10; yy < TY + 30 && topRow < 0; yy++) {
      let n = 0;
      for (let xx = t.x + 20; xx < t.x + SEP - 10; xx++) if (lum(px(xx, yy)) < lum(spec.bg) - 30) n++;
      if (n >= 30) topRow = yy;
    }
    checks.push({ name: `t${i} top edge`, ok: Math.abs(topRow - TY) <= 2, detail: `top ${topRow} vs declared ${TY}` });
  });
  // 9. row alignment across tickets (from the per-ticket tops above)
  const tops = checks.filter((c) => c.name.endsWith("top edge")).map((c) => Number(c.detail.split(" ")[1]));
  check("row alignment ≤2px", tops.length === 3 && Math.max(...tops) - Math.min(...tops) <= 2, `tops ${tops.join(",")}`);
  // 10. margins: the outer tickets' boxes sit ≥8px inside
  const first = spec.tickets[0], last = spec.tickets[spec.tickets.length - 1];
  check("margins ≥8px", first.x >= 8 && last.x + TW <= W - 8, `${first.x} / ${last.x + TW} vs ${W - 8}`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ file: del, size: `${img.width}x${img.height}`, rung: spec.rung, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
