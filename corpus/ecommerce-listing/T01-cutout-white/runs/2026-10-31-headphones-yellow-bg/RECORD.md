# Run — 2026-10-31 — headphones-yellow-bg

- **material 材料:** ../materials/raw/headphones-yellow-bg.jpg (sha256 543341f8…, T1)
- **model 模型:** u2net (CLI cut-subject, 2.1s CPU)
- **executor 执行者:** agent (ZCode session, interactive attribution loop)

## Op chain 算子链

```
compo new . --width 800 --height 800
apply: importImage(fill #fff 800×800) + addLayer white + addLayer subject (native 1200×800)
compo cut-subject . --layer subject            (u2net → images/subject.mask.png, coverage 23.7%)
apply: updateLayer subject transform (fit: bbox 537×568 → scale 1.4085, T&B touch, wRatio 0.945)
render pass1.png                               (v1: enclosed arc hole shows original yellow bg)
node tools/mask-clean-render.mjs . pass1.png --hue 224,186,46 --tol 60 --dilate 1 --close 3
apply: setMask source input/subject.mask.clean.png
render deliverable.png → flatten-white → JPG q95
node tools/mask-clean-render.mjs . deliverable.png --tol 75 (2nd feedback iteration)
apply + render + JPG                           (final)
accept/white-bg.mjs --bg 224,186,46 --bg-tol 60
```

## Engine cross-check 引擎互证

probe --subject after fit: bbox 776×800 (T&B touch), occupancy 0.97×1.0.
(注: probe --subject 的 pixels 口径含图层足迹,与蒙版后可见像素不同 — 另记)

## Instrument verdict 验收结论

PASS — parts 1, bg badPx 0, ring 0, bgClue frac 0.0017. See verdict.json.
Residual bg-color px: 223,539 (v1) → 1,804 (final, 0.28% — edge blend only).

## Human clauses 人工条款

| clause | verdict | reason |
|---|---|---|
| no watermark/logo/text | pass | raw material clean |
| front-facing | pass | product laid flat, full silhouette |
| apparel: no mannequin/hanger | n/a | electronics |
| not over-edited | pass | subject pixels untouched; only mask work |

## Attribution 归因 (3 findings, all resolved in-run)

1. **skill defect — hole cleanup missing from the flow.** u2net keeps the
   ENCLOSED background (arc interior ~110k px of yellow). skills/cut-subject.md
   documents ghost-painting but the T01 flow had no hole step. → Fixed:
   `tools/mask-clean-render.mjs` (render-feedback: measure residual bg color
   on the v1 RENDER, map through the layer transform, erase from the mask,
   re-import via setMask). Raw-space color-family morphology
   (`tools/mask-cleanup.mjs`) was tried first and REJECTED — it under-detects
   through lighting shifts and eats warm-lit subject pixels.
2. **software-defect #2 — doc-space mask painting refuses non-canvas
   masks. FIXED 2026-10-31.** `strokePath target:mask` errored "mask raster
   is 1200×800 but the canvas is 800×800" — blocking op-native hole cleanup
   on native-size layers, the normal state after cut-subject. Fix: canvas-
   sized masks keep doc-space painting; native-size (linked) masks map doc
   strokes through the layer transform (mean scale, sub-0.1% rounding
   tolerance); malformed points (array pairs instead of {x,y}) are refused
   loudly instead of NaN-painting nothing. Regression tests in
   test/stroke-op.test.ts.
3. **software-defect #1 — no RGB JPEG export. FIXED 2026-10-31.** The 白底图
   spec requires JPG; the CLI only rendered PNG. Fix: `render -o out.jpg`
   (RGB JPEG, alpha over white, --quality), test/jpg-export.test.ts. The
   out-of-band flatten+convert step is gone from the flow.

Attribution loop notes (instrument): the components clause caught a REAL
subject split when cleanup params severed the yoke connector (erode 1 +
dilate 2); final params erode 1 / dilate 1 / close 3 keep the subject one
piece. The closing also re-adds mask over bright hole slivers → the 2nd
feedback iteration (tol 75) is required. Both are recorded in the tool
headers.

## Outcome 结果

**PASS** — first material through the full campaign loop: run → verify →
attribute → fix (tool + skill) → re-verify. 2 software-defect candidates
filed, 1 skill tool crystallized, T01 flow updated with the hole-cleanup
step and the uniform-bg color-key alternative.
