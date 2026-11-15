#!/usr/bin/env node
// gen-spread.mjs — the T03 画册跨页 generator: the A5 landscape
// spread at print discipline. The crossing band (the inverted-teal
// acrylic, source band declared) bleeds past the head trim and both
// page trims; the CJK type field sits inside the declared margins on
// a 25px baseline grid; folios + footer rules as engine layers.
// usage: gen-spread.mjs <materials-dir>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { join } from "node:path";

const MAT = process.argv[2];
if (!MAT) { console.error("usage: gen-spread.mjs <materials-dir>"); process.exit(2); }

// the mm→px table (150dpi)
const MM = (v) => Math.round(v * 150 / 25.4);
const PAGEW = MM(148), PAGEH = MM(210);      // 874 1240
const SPW = 2 * PAGEW, SPH = PAGEH;          // 1748 1240
const BLEED = MM(3);                         // 18
const CANW = SPW + 2 * BLEED, CANH = SPH + 2 * BLEED; // 1784 1276
const OX = BLEED, OY = BLEED;
const GUTTER = OX + PAGEW;                   // 892
const MARGIN = MM(15);                       // 89
const GUTIN = MM(12);                        // 71
const BAND_B = 620;                          // the band's bottom (canvas y)
const GRID = 25, GRID_Y0 = 700;

const SANS = '"Microsoft YaHei", "Segoe UI", sans-serif';

const SPEC = {
  canvas: { W: CANW, H: CANH }, spread: { w: SPW, h: SPH, x: OX, y: OY }, BLEED,
  MM: { PAGEW, PAGEH, MARGIN, GUTIN },
  gutter: { x: GUTTER, inset: GUTIN },
  band: { file: "mercury-rising.jpg", invert: true, srcW: 2259, srcH: 3237,
    src: [0, 900, 2259, 757],
    t: { x: 0, y: 0, w: CANW, h: BAND_B },
    windows: [[200, 220, 300, 200], [1230, 260, 300, 200]] },
  type: {
    heading: { text: "夏日声响", size: 60, bold: true, x: OX + MARGIN, y: 700,
      window: [OX + MARGIN, 692, 500, 90], inkMin: 0.05 },
    sub: { text: "2016 户外音乐节 · 展览画册", size: 24, x: OX + MARGIN, y: 775 },
    leftParas: [
      { text: "暮色降临，天际线的轮廓在余晖中逐渐清晰。城市的灯火与晚霞交织，勾勒出一整天的句点。", x: OX + MARGIN, y: 850 },
      { text: "展览以「声响」为线索，把黄昏时分的十二张城市切片并置成一条走廊。", x: OX + MARGIN, y: 925 },
    ],
    rightCols: [
      { text: "画册的第 12–13 跨页，是整本册子的转折：照片越过装订线，把两页缝进同一片暮色。", x: GUTTER + GUTIN, y: 700 },
      { text: "右栏的文字沿外缘收拢，留出指腹翻页的余地；页脚的页码安在各自的外角。", x: GUTTER + GUTIN + 340, y: 700 },
      { text: "全部字行落在 25 像素的基准网格上——网格不可见，但行距诚实。", x: GUTTER + GUTIN, y: 850 },
    ],
    folios: [
      { text: "12", x: OX + MARGIN, y: 1150, window: [OX + MARGIN - 10, 1142, 60, 50] },
      { text: "13", x: OX + SPW - MARGIN - 20, y: 1150, window: [OX + SPW - MARGIN - 30, 1142, 60, 50] },
    ],
    colW: 340, safe: 40,
  },
  grid: { pitch: GRID, origin: GRID_Y0 },
};
// body sizes + the column windows
for (const p of SPEC.type.leftParas) { p.size = 20; p.window = [p.x - 8, p.y - 10, 690, 70]; }
for (const c of SPEC.type.rightCols) { c.size = 18; c.window = [c.x - 8, c.y - 10, 330, 66]; }

mkdirSync("images", { recursive: true });
copyFileSync(join(MAT, "mercury-rising.jpg"), "images/mercury-rising.jpg");

// the band asset: the declared source band, scaled to the full canvas width
(async () => {
  const img = await loadImage(join(MAT, "mercury-rising.jpg"));
  const cv = createCanvas(CANW, BAND_B), x = cv.getContext("2d");
  x.drawImage(img, SPEC.band.src[0], SPEC.band.src[1], SPEC.band.src[2], SPEC.band.src[3], 0, 0, CANW, BAND_B);
  const idata = x.getImageData(0, 0, CANW, BAND_B);
  for (let i = 0; i < idata.data.length; i += 4) {
    idata.data[i] = 255 - idata.data[i]; idata.data[i + 1] = 255 - idata.data[i + 1]; idata.data[i + 2] = 255 - idata.data[i + 2];
  }
  x.putImageData(idata, 0, 0);
  writeFileSync("images/band-teal.png", cv.toBuffer("image/png"));
})();

const textLayer = (id, t) => ({
  id, kind: "image",
  text: { content: t.text, font: t.font ?? SANS, size: t.size,
    color: t.color ?? [40, 40, 44], align: t.align ?? "left", bold: t.bold ?? false, boxW: t.boxW ?? 700 },
  transform: { x: t.x, y: t.y },
});

const rule = (id, x0, y, w) => ({ id, kind: "image", imageFile: "images/rule.png", transform: { x: x0, y } });

// the stock base + the footer rule asset (1px dark, per page's text width)
{
  const cv = createCanvas(CANW, CANH), x = cv.getContext("2d");
  x.fillStyle = "#fafafa"; x.fillRect(0, 0, CANW, CANH);
  writeFileSync("images/stock.png", cv.toBuffer("image/png"));
}
{
  const cv = createCanvas(690, 2), x = cv.getContext("2d");
  x.fillStyle = "rgb(120,120,124)"; x.fillRect(0, 0, 690, 2);
  writeFileSync("images/rule.png", cv.toBuffer("image/png"));
}

const ops = [
  { op: "addLayer", layer: { id: "page", kind: "image", imageFile: "images/stock.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "band", kind: "image", imageFile: "images/band-teal.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: textLayer("heading", { ...SPEC.type.heading, bold: true }) },
  { op: "addLayer", layer: textLayer("sub", { ...SPEC.type.sub, color: [95, 95, 100] }) },
  ...SPEC.type.leftParas.map((p, i) => ({ op: "addLayer", layer: textLayer(`lp${i}`, { ...p, color: [70, 70, 75], boxW: 690 }) })),
  ...SPEC.type.rightCols.map((c, i) => ({ op: "addLayer", layer: textLayer(`rc${i}`, { ...c, color: [70, 70, 75], boxW: 330 }) })),
  ...SPEC.type.folios.map((f, i) => ({ op: "addLayer", layer: textLayer(`folio${i}`, { text: f.text, size: 24, x: f.x, y: f.y, color: [60, 60, 65] }) })),
  { op: "addLayer", layer: rule("ruleL", OX + MARGIN, 1200) },
  { op: "addLayer", layer: rule("ruleR", GUTTER + GUTIN, 1200) },
];

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("spread-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-spread: ${CANW}x${CANH} — band 0..${BAND_B} crossing the gutter, grid ${GRID}px, folios 12/13`);
