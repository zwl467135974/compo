#!/usr/bin/env node
// gen-theme.mjs — the T07 theme-swap generator: hue-targeted swaps over
// the assembled page through the engine's color-replace stroke kernel
// (sampling 'background' matches the FROM color by Chebyshev tolerance;
// mode 'hue' moves only the hue — texture and luminosity survive).
// usage: node gen-theme.mjs a   → 618 red/gold → 双11 purple/blue
//        node gen-theme.mjs b   → applied to theme-a's deliverable → 年货节
// Each swap: a full-coverage zigzag stroke clipped to the zone (selection),
// dabs ≤ size/2 apart so the replace covers every pixel once.
import { writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const theme = process.argv[2] === "b" ? "b" : "a";
const W = 750, H = 2134;
mkdirSync("images", { recursive: true });
const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// band geometry (from the T06 spec: nav 60, kv 600, cd 300, coupons 240,
// grid 390, floor 544)
const BANDS = { nav: [0, 60], kv: [60, 600], cd: [660, 300], coupons: [960, 240], grid: [1200, 390], floor: [1590, 544] };

// a full-coverage zigzag across a rect — the engine stamps AT the points
// (no interpolation between them: the first run gave each row just its two
// endpoints and only the two end dabs landed, ~20% coverage everywhere),
// so points are DENSE: every 15px along every row (rows every size/2)
const zigzag = (x0, y0, w, h, size) => {
  const pts = [];
  const rowStep = Math.max(8, Math.floor(size / 2));
  const colStep = 15;
  let forward = true;
  for (let yy = y0 + 8; yy < y0 + h + rowStep; yy += rowStep) {
    const yr = Math.min(yy, y0 + h - 2);
    if (forward) for (let xx = x0 + 8; xx < x0 + w; xx += colStep) pts.push({ x: xx, y: yr });
    else for (let xx = x0 + w - 2; xx >= x0 + 8; xx -= colStep) pts.push({ x: xx, y: yr });
    forward = !forward;
  }
  return pts;
};

// theme declarations: per-zone swaps [zone rect, from, to, mode, tolerance]
// + a measurement window (a FLAT patch of the from-surface — hit/residue
// shares measured there, never over mixed content: the first run's
// whole-band windows counted photos into the denominator)
// tol 0.2 for hue swaps: covers the surface's gradient family (≤0.16)
// while EXCLUDING dark strokes (0.40+), gold (0.73) and photos; the field
// swap uses tol 0.06 so the white cards (0.082 away) stay white
const SWAPS = theme === "a"
  ? {
      // 618 red/gold → 双11 purple/blue
      swaps: [
        // the KV field is a THREE-stop gradient + a warm radial glow: one
        // from-color can't span it (the first run's single stroke left the
        // top band red and the glow untouched) — one stroke per stop, and
        // the glow's warm accent is DECLARED KEPT (双11 pages keep warm
        // glow accents on violet fields)
        { name: "kv-field-top", zone: [0, 60, 750, 200], win: [8, 70, 80, 40], from: [143, 18, 18], to: [94, 42, 214], mode: "hue", tol: 0.22 },
        { name: "kv-field-mid", zone: [0, 260, 750, 220], win: [8, 300, 80, 40], from: [163, 24, 24], to: [94, 42, 214], mode: "hue", tol: 0.22 },
        { name: "kv-field-bot", zone: [0, 480, 750, 180], win: [8, 500, 80, 40], from: [122, 14, 14], to: [94, 42, 214], mode: "hue", tol: 0.22 },
        { name: "cd-panel", zone: [0, 660, 750, 300], win: [8, 668, 80, 40], from: [126, 230, 63], to: [42, 124, 230], mode: "hue", tol: 0.2 },
        { name: "coupon-bodies", zone: [0, 960, 750, 240], win: [30, 975, 60, 40], from: [163, 24, 24], to: [94, 42, 214], mode: "hue", tol: 0.45 },
        { name: "nav-title", zone: [0, 0, 300, 60], win: [16, 12, 220, 36], from: [196, 20, 20], to: [94, 42, 214], mode: "hue", tol: 0.6 },
        { name: "price-1", zone: [22, 1778, 340, 56], win: [40, 1786, 200, 40], from: [224, 32, 32], to: [94, 42, 214], mode: "hue", tol: 0.6 },
        { name: "price-2", zone: [392, 1778, 340, 56], win: [410, 1786, 200, 40], from: [224, 32, 32], to: [94, 42, 214], mode: "hue", tol: 0.6 },
        { name: "price-3", zone: [22, 2027, 340, 56], win: [40, 2035, 200, 40], from: [224, 32, 32], to: [94, 42, 214], mode: "hue", tol: 0.6 },
        { name: "price-4", zone: [392, 2027, 340, 56], win: [410, 2035, 200, 40], from: [224, 32, 32], to: [94, 42, 214], mode: "hue", tol: 0.6 },
        { name: "page-field", zone: [0, 660, 750, 1474], win: [736, 1230, 12, 50], from: [244, 241, 234], to: [236, 240, 250], mode: "color", tol: 0.06 },
      ],
      kept: [
        { name: "gold-lockup", win: [240, 172, 12, 12] },      // inside a gold glyph (scanned all-gold)
        { name: "countdown-digit", win: [502, 730, 14, 14] },   // inside the digit stroke (scanned all-black)
        { name: "grid-icons", win: [80, 1235, 50, 40] },       // real icon tiles stay natural
        { name: "floor-photo", win: [420, 1640, 70, 50] },     // product photos stay natural
        { name: "badge-green", win: [14, 1871, 30, 16] },      // NEW badge keeps its green
        { name: "badge-orange", win: [386, 1871, 30, 16] },    // 爆款 badge keeps its orange
      ],
    }
  : {
      // 双11 purple/blue → 年货节 crimson (from theme-a's deliverable)
      swaps: [
        { name: "kv-field-top", zone: [0, 60, 750, 200], win: [8, 70, 80, 40], from: [66, 39, 128], to: [200, 16, 48], mode: "hue", tol: 0.25 },
        { name: "kv-field-mid", zone: [0, 260, 750, 220], win: [8, 300, 80, 40], from: [73, 46, 136], to: [200, 16, 48], mode: "hue", tol: 0.25 },
        { name: "kv-field-bot", zone: [0, 480, 750, 180], win: [8, 500, 80, 40], from: [65, 40, 122], to: [200, 16, 48], mode: "hue", tol: 0.25 },
        { name: "cd-panel", zone: [0, 660, 750, 300], win: [8, 668, 80, 40], from: [147, 182, 227], to: [220, 60, 60], mode: "hue", tol: 0.25 },
        { name: "coupon-bodies", zone: [0, 960, 750, 240], win: [30, 975, 60, 40], from: [94, 42, 214], to: [200, 16, 48], mode: "hue", tol: 0.45 },
        { name: "nav-title", zone: [0, 0, 300, 60], win: [16, 12, 220, 36], from: [94, 42, 214], to: [200, 16, 48], mode: "hue", tol: 0.6 },
        { name: "price-1", zone: [22, 1778, 340, 56], win: [40, 1786, 200, 40], from: [94, 42, 214], to: [200, 16, 48], mode: "hue", tol: 0.6 },
        { name: "price-2", zone: [392, 1778, 340, 56], win: [410, 1786, 200, 40], from: [94, 42, 214], to: [200, 16, 48], mode: "hue", tol: 0.6 },
        { name: "price-3", zone: [22, 2027, 340, 56], win: [40, 2035, 200, 40], from: [94, 42, 214], to: [200, 16, 48], mode: "hue", tol: 0.6 },
        { name: "price-4", zone: [392, 2027, 340, 56], win: [410, 2035, 200, 40], from: [94, 42, 214], to: [200, 16, 48], mode: "hue", tol: 0.6 },
        { name: "page-field", zone: [0, 660, 750, 1474], win: [736, 1230, 12, 50], from: [236, 240, 250], to: [246, 238, 230], mode: "color", tol: 0.06 },
      ],
      kept: [
        { name: "gold-lockup", win: [240, 172, 12, 12] },
        { name: "countdown-digit", win: [502, 730, 14, 14] },
        { name: "grid-icons", win: [80, 1235, 50, 40] },
        { name: "floor-photo", win: [420, 1640, 70, 50] },
        { name: "badge-green", win: [14, 1871, 30, 16] },
        { name: "badge-orange", win: [386, 1871, 30, 16] },
      ],
    };

const src = theme === "b"
  ? join(DIR, "T07-themes/runs/2026-11-11-a/deliverable.png")
  : join(DIR, "T06-assembly/runs/2026-11-11/deliverable.png");

copyFileSync(src, "images/carrier.png");

const ops = [
  { op: "importImage", as: "carrier", source: "images/carrier.png" },
  { op: "addLayer", layer: { id: "page", kind: "image", imageFile: "images/carrier.png", transform: { x: 0, y: 0, width: W, height: H } } },
];
for (const s of SWAPS.swaps) {
  ops.push({
    op: "strokePath",
    id: "page",
    tool: "color-replace",
    points: zigzag(s.zone[0], s.zone[1], s.zone[2], s.zone[3], 60),
    size: 60,
    selection: { x: s.zone[0], y: s.zone[1], w: s.zone[2], h: s.zone[3] },
    mode: s.mode,
    sampling: "background",
    limits: "discontiguous",
    tolerance: s.tol,
    color: s.to,
    background: s.from,
  });
}
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("theme-spec.json", JSON.stringify({ theme, canvas: { W, H }, carrier: "images/carrier.png", swaps: SWAPS.swaps, kept: SWAPS.kept }, null, 2));
console.log(`gen-theme [${theme}]: ${SWAPS.swaps.length} swap strokes + ${SWAPS.kept.length} kept windows declared`);
