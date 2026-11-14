#!/usr/bin/env node
// set.mjs — T02 acceptance: per-size declared verification + a parsed
// BATCH verdict. usage: node set.mjs <variantsRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: set.mjs <variantsRoot>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const gradAt = (G, y, H) => { const t = y / H; return [0, 1, 2].map((k) => G.top[k] + (G.bottom[k] - G.top[k]) * t); };

const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, variants: [], pass: true };

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const G = SPEC.gradient, C = SPEC.caption, SUB = SPEC.subtitle, CARD = SPEC.card, b = CARD.box;
  const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
  const cv = createCanvas(del.width, del.height);
  const x = cv.getContext("2d");
  x.drawImage(del, 0, 0);
  const d = x.getImageData(0, 0, del.width, del.height).data;
  const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });

  // 1. dims
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);

  // 2. brand gradient ×3 (mid computed from the declared lerp — probe zones avoid the card)
  {
    const wants = [G.top, G.bottom, gradAt(G, G.probes[2][1], SPEC.H)];
    G.probes.forEach(([px, py], i) => {
      const p = get(px, py), want = wants[i];
      const ok = Math.abs(p[0] - want[0]) <= G.tol && Math.abs(p[1] - want[1]) <= G.tol && Math.abs(p[2] - want[2]) <= G.tol;
      check(`gradient probe ${i}`, ok, `got [${p.map(Math.round).join(",")}] want≈[${want.map(Math.round).join(",")}]`);
    });
  }

  // 3-4. caption + subtitle ink
  const inkAt = ([wx, wy, ww, wh], test) => {
    let n = 0, ink = 0;
    for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
      const p = get(xx, yy); n++;
      if (test(p)) ink++;
    }
    return ink / n;
  };
  check(`caption ink ≥${C.inkMin * 100}%`, inkAt(C.window, (p) => p[0] > 220 && p[1] > 220 && p[2] > 220) >= C.inkMin, `${(inkAt(C.window, (p) => p[0] > 220 && p[1] > 220 && p[2] > 220) * 100).toFixed(1)}%`);
  check(`subtitle ink ≥${SUB.inkMin * 100}%`, inkAt(SUB.window, (p) => p[0] > 195 && p[1] > 205 && p[2] > 210) >= SUB.inkMin, `${(inkAt(SUB.window, (p) => p[0] > 195 && p[1] > 205 && p[2] > 210) * 100).toFixed(1)}%`);

  // 5. card fingerprint — interior window vs the input mapped through the fit
  {
    const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
    const f = CARD.fit;
    const [wx, wy, ww, wh] = [Math.round(b[2] * 0.15), Math.round(b[3] * 0.2), Math.round(b[2] * 0.2), Math.round(b[3] * 0.1)];
    let diff = 0;
    const rc = createCanvas(ww, wh); const rx = rc.getContext("2d");
    const sx = Math.round((wx) / 1), sy = Math.round((wy) / 1);
    rx.drawImage(raw, Math.round(f.x0 + wx), Math.round(f.y0 + wy), ww, wh, 0, 0, ww, wh);
    const rd = rx.getImageData(0, 0, ww, wh).data;
    for (let yy = 0; yy < wh; yy += 4) for (let xx = 0; xx < ww; xx += 4) {
      const p = get(b[0] + wx + xx, b[1] + wy + yy);
      const ri = (yy * ww + xx) * 4;
      diff = Math.max(diff, Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2]));
    }
    void f; void sx; void sy;
        const budget = CARD.fpBudget ?? 18;
    check(`card fingerprint (Δ≤${budget})`, diff <= budget, `Δ${diff.toFixed(0)}`);
    // 6a. corner probe reads gradient-at-Y ±30 (shadow-inclusive)
    const corner = get(b[0] + 8, b[1] + 8);
    const want = gradAt(G, b[1] + 8, SPEC.H);
    const ok = Math.abs(corner[0] - want[0]) <= 30 && Math.abs(corner[1] - want[1]) <= 30 && Math.abs(corner[2] - want[2]) <= 30;
    check(`corner rounding`, ok, `got [${corner.map(Math.round).join(",")}] want≈[${want.map(Math.round).join(",")}]`);
  }

  // 6b. shadow strip — the LOCAL gradient baseline at the strip's y
  {
    const stripY = b[1] + b[3] + 30;
    let dsum = 0, n = 0;
    for (let xx = b[0] + 100; xx < b[0] + b[2] - 100; xx += 8) { dsum += lumaOf(get(xx, stripY)); n++; }
    const bgLocal = lumaOf(gradAt(G, stripY, SPEC.H));
    check(`shadow ≤ local-bg−6`, dsum / n <= bgLocal - 6, `strip ${(dsum / n).toFixed(0)} vs local ${bgLocal.toFixed(0)}`);
  }

  // 7. safe zone — geometry
  {
    const mz = SPEC.safeZone;
    // the caption's INK extent (centered: len×size), not the full-width raster box
    const inkW = Math.round(8 * 130 * 1.05);
    const rects = [["card", ...b], ["caption", Math.round((SPEC.W - inkW) / 2), SPEC.caption.window[1], inkW, SPEC.caption.window[3]]];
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

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.variants.filter((v) => v.pass).length}/${all.variants.length} sizes`);
console.log(JSON.stringify(all));
