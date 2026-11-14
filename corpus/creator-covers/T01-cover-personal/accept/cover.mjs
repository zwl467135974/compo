#!/usr/bin/env node
// cover.mjs — T01 acceptance: declared-spec verification of the
// 人像大字封面. usage: node cover.mjs <project-dir>
// Reads cover-spec.json (every geometry/threshold is declared there) and
// measures the rendered deliverable.jpg against it.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: cover.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "cover-spec.json"), "utf8"));
const S = SPEC.subject, F = SPEC.field, T = SPEC.title;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
const dmax = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
const winStats = ([wx, wy, ww, wh]) => {
  let n = 0, ink = 0, dark = 0, sum = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy), l = luma(p); n++; sum += l;
    if (p[0] > 210 && p[1] > 210 && p[2] > 210) ink++;
    if (l <= 60) dark++;
  }
  return { n, ink, dark, meanLuma: sum / n };
};

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check(`dims 1920×1080`, del.width === 1920 && del.height === 1080, `${del.width}×${del.height}`);

// 2. declared gradient field probes
for (let i = 0; i < F.probes.length; i++) {
  const want = i === 0 ? F.top : F.bottom;
  const p = get(...F.probes[i]);
  check(`field probe ${i} ≈ [${want.join(",")}]`, dmax(p, want) <= F.tol, `got [${p.map(Math.round).join(",")}]`);
}

// 3. panels lighter than adjacent field
for (const p of F.panels) {
  const inP = luma(get(p.x + Math.floor(p.w / 2), p.sampleY));
  const out = luma(get(p.refX, p.sampleY));
  check(`panel @${p.x} +${p.lumadelta} luma vs field`, inP - out >= p.lumadelta, `panel ${inP.toFixed(0)} vs field ${out.toFixed(0)}`);
}

// 4. cutout proof — above-head window reads field, not the white wall
{
  const [wx, wy, ww, wh] = S.edgeProbe.box;
  let sum = 0, n = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) { sum += luma(get(xx, yy)); n++; }
  check(`cutout proof (above-head ≤${S.edgeProbe.maxLuma})`, sum / n <= S.edgeProbe.maxLuma, `mean ${((sum) / n).toFixed(0)}`);
}

// 5. subject fingerprints vs the raw's mapped windows
{
  const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
  const rc = createCanvas(S.w, S.h); const rx = rc.getContext("2d");
  rx.drawImage(raw, 0, 0, S.w, S.h);
  const rd = rx.getImageData(0, 0, S.w, S.h).data;
  const rget = (xx, yy) => { const i = (yy * S.w + xx) * 4; return [rd[i], rd[i + 1], rd[i + 2]]; };
  for (const fp of S.fingerprint) {
    const [sx, sy, sw, sh] = fp.src;
    const fx = Math.round(sx * S.scale), fy = Math.round(sy * S.scale);
    const fw = Math.max(4, Math.round(sw * S.scale)), fh = Math.max(4, Math.round(sh * S.scale));
    let diff = 0;
    const x0 = fx + Math.round(fw * 0.3), y0 = fy + Math.round(fh * 0.3); // interior only: matte-edge softness never samples
    const x1 = fx + Math.round(fw * 0.9), y1 = fy + Math.round(fh * 0.9);
    for (let yy = y0; yy < y1; yy += 3) for (let xx = x0; xx < x1; xx += 3) {
      if (xx >= S.w || yy >= S.h) continue;
      diff = Math.max(diff, dmax(get(S.x + xx, S.y + yy), rget(xx, yy)));
    }
    check(`fingerprint ${fp.name} (Δ≤18)`, diff <= 18, `Δ${diff.toFixed(0)}`);
  }
}

// 6-7. L1 ink + separation strip
{
  const st = winStats(T.l1.box);
  check(`L1 ink ≥${T.l1.inkMin * 100}%`, st.ink / st.n >= T.l1.inkMin, `${((100 * st.ink) / st.n).toFixed(1)}%`);
  const [sx, sy, sw, sh] = T.l1.stripAbove.box;
  let sum = 0, n = 0;
  for (let yy = sy; yy < sy + sh; yy++) for (let xx = sx; xx < sx + sw; xx++) { sum += luma(get(xx, yy)); n++; }
  check(`L1 strip ≤${T.l1.stripAbove.maxLuma}`, sum / n <= T.l1.stripAbove.maxLuma, `${(sum / n).toFixed(0)}`);
}

// 8. banner share
{
  const [wx, wy, ww, wh] = T.banner.box;
  let n = 0, red = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (Math.abs(p[0] - T.banner.color[0]) <= 45 && Math.abs(p[1] - T.banner.color[1]) <= 45 && Math.abs(p[2] - T.banner.color[2]) <= 45) red++;
  }
  check(`banner red ≥${T.banner.shareMin * 100}%`, red / n >= T.banner.shareMin, `${((100 * red) / n).toFixed(1)}%`);
}

// 9-10. L2a ink + stroke rim
{
  const st = winStats(T.l2a.window);
  check(`L2a ink ≥${T.l2a.inkMin * 100}%`, st.ink / st.n >= T.l2a.inkMin, `${((100 * st.ink) / st.n).toFixed(1)}%`);
  check(`L2a stroke ≥${T.l2a.strokeMin * 100}%`, st.dark / st.n >= T.l2a.strokeMin, `${((100 * st.dark) / st.n).toFixed(1)}%`);
}

// 11. vs amber
{
  const [wx, wy, ww, wh] = T.vs.window;
  let n = 0, amber = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (Math.abs(p[0] - T.vs.color[0]) <= 45 && Math.abs(p[1] - T.vs.color[1]) <= 45 && Math.abs(p[2] - T.vs.color[2]) <= 45) amber++;
  }
  check(`vs amber ≥${T.vs.inkMin * 100}%`, amber / n >= T.vs.inkMin, `${((100 * amber) / n).toFixed(1)}%`);
}

// 12. L2c ink
{
  const st = winStats(T.l2c.window);
  check(`L2c ink ≥${T.l2c.inkMin * 100}%`, st.ink / st.n >= T.l2c.inkMin, `${((100 * st.ink) / st.n).toFixed(1)}%`);
}

// 13. safe zone — no near-white ink in any 80px margin band OUTSIDE the
// declared subject bleed rect (subject full-bleed is legal by design;
// text cannot hide inside it — all text boxes sit x≤1040)
{
  const mz = T.safeZone;
  const [brx, bry, brw, brh] = S.bleedRect;
  const inBleed = (xx, yy) => xx >= brx && xx < brx + brw && yy >= bry && yy < bry + brh;
  const bands = [
    [0, 0, 1920, mz], [0, 1080 - mz, 1920, mz], [0, 0, mz, 1080], [1920 - mz, 0, mz, 1080],
  ];
  let bad = 0;
  for (const [bx, by, bw, bh] of bands) {
    for (let yy = by; yy < by + bh; yy += 2) for (let xx = bx; xx < bx + bw; xx += 2) {
      if (inBleed(xx, yy)) continue;
      const p = get(xx, yy);
      if (p[0] > 210 && p[1] > 210 && p[2] > 210) bad++;
    }
  }
  check(`safe zone ${mz}px no text ink (subject bleed excluded)`, bad === 0, `${bad} bright px`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
