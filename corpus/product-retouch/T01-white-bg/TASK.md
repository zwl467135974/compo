# T01 — 白底图 (pure-white listing image)

Task card #1 of [product-retouch](../README.md) — the classic listing
artifact: the studio-gray bg pulled to PURE WHITE without eating the
white sole or the soft shadow. The hard case the map warns about:
**near-white-on-white** — the shoe's luma range (10..247) overlaps the
bg's (211..239) almost completely, so a global white-point pull clips
the sole's texture and a naive threshold hard-cuts the bg. The craft:
a pen-style silhouette mask protecting each shoe (declared polygons
off a coordinate grid), the whitening applied OUTSIDE them, judged at
the edge (two rings per polygon + bright-texture retention + shadow
integrity).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-sneaker-studio.jpg` (1600×2000)
- **Deliverable 交付物:** `deliverable.jpg` + `white-spec.json`

## Design 设计 (declared)

Curves white-point pull (points 0→0 · 211→246 · 212→255 · 255→255)
masked to the bg (the mask asset: white canvas + the two shoe
polygons black, feathered 6px). Polygons declared in white-spec.json
(left shoe 9 points, right shoe 12 points — placed off the coordinate
grid overlay).

## Acceptance 验收 — `accept/white.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1600×2000 |
| 2 | bg whiteness | 6 zones (4 corners + 2 mid-edges) mean ≥250 |
| 3 | shoe protection | 3 interior windows Δ≤10 vs the raw (protected pixels unchanged) |
| 4 | bright-texture retention | the sole window's ≥230-luma share within ±5% of the raw's (the pull didn't clip the sole) |
| 5 | shadow integrity | the shadow band's ≤130-luma count ≥90% of the raw's (the soft shadow survived the whitening) |
| 6 | edge rings ×2 shoes | INSIDE-ring (8px inside the polygon) mean ≥240 — no clipped shoe ring; OUTSIDE-ring (8px outside) mean ≥245 — no leftover gray ring |

Human clauses: at zoom the shoes carry their full texture (sole tread,
fabric), the bg reads pure white everywhere, the shadow reads natural —
image by image.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
