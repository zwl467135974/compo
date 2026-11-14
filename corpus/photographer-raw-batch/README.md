# photographer-raw-batch — 摄影师 RAW 与批处理 direction

General photographers: **ACR-style development, cull/crop/batch export,
watermarking** (the occupation-map row: priority 100, scale 5, freq 5 —
one of the three 100-tier directions). Direction #4 in the corpus
campaign — the first direction off the e-commerce block, and the first
whose craft is TONAL (adjustments on real photographs) rather than
compositional.

[English](README.md) | 中文同文（双语合一）。

## Task inventory 任务清单

| # | task 任务 | craft 工艺 | engine surface 引擎面 |
|---|---|---|---|
| T01 | ACR 式显影配方 | a declared development recipe applied reproducibly to real photos (lift/warm/pop, no destructive clipping, texture survives) | `camera-raw` (Photoshop's measured tables) |
| T02 | 批量同配方 batch | the SAME recipe across N photos in one pass + per-photo verdicts | batch pipeline |
| T03 | 裁剪/水印 export | spec-crop ratios + a declared watermark stamp at export | crop, text stamp |

## Sources 素材源

- `materials/raw/` — real photographs from the web index (web-reference
  discipline: source URLs registered, watermark kept as-is): a sky/clouds
  landscape (720×1280 WebP) and a window-portrait with autumn/snow
  background (1280×1280 JPEG). Both decode on @napi-rs/canvas.
- The development reference: the engine's own `camera-raw` rides
  **Photoshop's measured Camera Raw tables** (763 LUTs bundled) — the
  industry oracle is IN the engine; the acceptance anchors on measured
  directional deltas + clipping bounds + detail retention.

## The quality bar 质量标准

[corpus/README.md](../README.md) — owner-set, one standard for every
direction. Serial T01→T0N, dated runs, real thresholds, image-by-image
inspection.
