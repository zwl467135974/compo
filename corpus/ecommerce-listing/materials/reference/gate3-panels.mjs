#!/usr/bin/env node
// gate3-panels.mjs — the round-2 human-gate comparison panels
// Per material × {white, transparent, shadow}: OUR deliverable | the Doubao
// reference, side by side. Framing NOTE: our white/transparent frames follow
// the platform spec (edge-touch for 白底图); the Doubao reference floats —
// the comparison anchor is EDGE QUALITY and completeness, not framing.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const RUNS = join(REPO, "corpus", "ecommerce-listing");
const DB = join(HERE, "doubao");
const OUT = join(HERE, "gate3");
mkdirSync(OUT, { recursive: true });

const MATERIALS = ["perfume-pink-bg", "headphones-yellow-bg", "sneaker-red-bg", "sneaker-soft-bg", "display-multi-object", "watch-gray-bg", "sneaker-urban-bg"];
const KINDS = [
  { id: "white", ours: (s) => join(RUNS, "T01-cutout-white/runs/2026-10-31-" + s, "deliverable-white.jpg"), ref: (s) => join(DB, s, s + "-white.jpg") },
  { id: "transparent", ours: (s) => join(RUNS, "T02-transparent/runs/2026-10-31-" + s, "deliverable-transparent.png"), ref: (s) => join(DB, s, s + "-cutout.png") },
  { id: "shadow", ours: (s) => join(RUNS, "T03-shadow/runs/2026-10-31-" + s, "deliverable-shadow.jpg"), ref: (s) => join(DB, s, s + "-shadow.jpg") },
];

for (const stem of MATERIALS) {
  for (const k of KINDS) {
    const oursP = k.ours(stem), refP = k.ref(stem);
    if (!existsSync(oursP) || !existsSync(refP)) { console.log("skip", stem, k.id); continue; }
    const a = await loadImage(readFileSync(oursP));
    const b = await loadImage(readFileSync(refP));
    const S = 500;
    const norm = (img) => {
      const sc = Math.min(S / img.width, S / img.height);
      const w = Math.round(img.width * sc), h = Math.round(img.height * sc);
      const cn = createCanvas(w, h); const cnx = cn.getContext("2d");
      cn.imageSmoothingQuality = "high";
      cnx.drawImage(img, 0, 0, w, h);
      return cn;
    };
    const na = norm(a), nb = norm(b);
    const panel = createCanvas(S * 2 + 30, S + 40);
    const px = panel.getContext("2d");
    px.fillStyle = "#808080"; px.fillRect(0, 0, panel.width, panel.height);
    px.fillStyle = "#ffffff"; px.fillRect(0, 0, S, S); px.fillRect(S + 30, 0, S, S);
    px.drawImage(na, (S - na.width) / 2, (S - na.height) / 2);
    px.drawImage(nb, S + 30 + (S - nb.width) / 2, (S - nb.height) / 2);
    px.fillStyle = "#000000"; px.font = "bold 20px sans-serif";
    px.fillText("OURS (compo)", 12, S + 26);
    px.fillText("DOUBAO REF", S + 42, S + 26);
    writeFileSync(join(OUT, `gate2-${stem}-${k.id}.png`), panel.toBuffer("image/png"));
    console.log("panel:", stem, k.id);
  }
}
