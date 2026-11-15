#!/usr/bin/env node
// themes.mjs — T03 acceptance: per-theme declared verification + a parsed
// BATCH verdict. usage: node themes.mjs <themesRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: themes.mjs <themesRoot>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, themes: [], pass: true };

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const B = SPEC.badge;
  const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
  const cv = createCanvas(del.width, del.height);
  const x = cv.getContext("2d");
  x.drawImage(del, 0, 0);
  const d = x.getImageData(0, 0, del.width, del.height).data;
  const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };

  // the ink test is POLARITY-AWARE with a HIERARCHY LEVEL: the primary
  // type reads at its full contrast; the SECONDARY type (sub/captions) is
  // deliberately mid-contrast — its band sits at l>165 on the dark theme
  // (the dark bg reads ~30; a missing text also reads ~30 — the
  // separation is the bg-vs-text gap, not the absolute level)
  const inkAt = (win, level = 200) => {
    const dark = SPEC.theme.polarity === "dark-ink";
    let n = 0, ink = 0;
    for (let yy = win[1]; yy < win[1] + win[3]; yy++) for (let xx = win[0]; xx < win[0] + win[2]; xx++) {
      const p = get(xx, yy); n++;
      const l = lumaOf(p);
      if (dark ? l < level : l > level) ink++;
    }
    return ink / n;
  };

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);

  // bg ≈ the declared theme color ±8
  {
    const p = get(30, 30);
    const ok = Math.abs(p[0] - SPEC.theme.bg[0]) <= 8 && Math.abs(p[1] - SPEC.theme.bg[1]) <= 8 && Math.abs(p[2] - SPEC.theme.bg[2]) <= 8;
    check(`bg ≈ [${SPEC.theme.bg.join(",")}]`, ok, `got [${p.map(Math.round).join(",")}]`);
  }

  // title + subtitle ink (polarity-aware)
  {
    const r = inkAt(SPEC.titleWin);
    check(`title ink ≥${SPEC.titleInkMin * 100}%`, r >= SPEC.titleInkMin, `${(r * 100).toFixed(1)}%`);
    const r2 = inkAt(SPEC.subWin, SPEC.theme.polarity === "dark-ink" ? 200 : 165);
    check(`sub ink ≥${SPEC.subInkMin * 100}%`, r2 >= SPEC.subInkMin, `${(r2 * 100).toFixed(1)}%`);
  }

  // badges — identical across themes (the identity device survives the swap)
  for (const [i, win] of B.windows.entries()) {
    let n = 0, green = 0, white = 0;
    for (let yy = win[1]; yy < win[1] + win[3]; yy++) for (let xx = win[0]; xx < win[0] + win[2]; xx++) {
      const p = get(xx, yy); n++;
      if (Math.abs(p[0] - B.color[0]) <= 45 && Math.abs(p[1] - B.color[1]) <= 45 && Math.abs(p[2] - B.color[2]) <= 45) green++;
      if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
    }
    check(`badge ${i + 1} green ≥${B.shareMin * 100}%`, green / n >= B.shareMin, `${((100 * green) / n).toFixed(1)}%`);
    check(`badge ${i + 1} numeral ≥${B.numeralInkMin * 100}%`, white / n >= B.numeralInkMin, `${((100 * white) / n).toFixed(1)}%`);
  }

  // name ink ×3 (polarity-aware)
  for (const [i, nm] of SPEC.names.entries()) {
    const r = inkAt(nm.window);
    check(`name ${i + 1} ink ≥${nm.inkMin * 100}%`, r >= nm.inkMin, `${(r * 100).toFixed(1)}%`);
  }

  // caption ink ×3
  for (const [i, c] of SPEC.caps.entries()) {
    const r = inkAt(c.window, SPEC.theme.polarity === "dark-ink" ? 200 : 165);
    check(`caption ${i + 1} ink ≥${c.inkMin * 100}%`, r >= c.inkMin, `${(r * 100).toFixed(1)}%`);
  }

  // safe zone — geometry (panels inside)
  {
    const mz = SPEC.safeZone;
    let bad = "";
    for (const [i, p] of SPEC.panels.entries()) {
      if (p.box[0] < mz || p.box[1] < mz || p.box[0] + p.box[2] > SPEC.W - mz || p.box[1] + p.box[3] > SPEC.H - mz) bad += ` panel${i + 1}`;
    }
    check(`safe zone ${mz}px`, bad === "", bad || "inside");
  }

  const pass = checks.every((c) => c.ok);
  all.pass = all.pass && pass;
  all.themes.push({ stem, pass, checks });
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.themes.filter((t) => t.pass).length}/${all.themes.length} themes`);
console.log(JSON.stringify(all));
