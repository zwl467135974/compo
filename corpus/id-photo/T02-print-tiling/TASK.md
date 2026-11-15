# T02 — 冲印排版 (print tiling)

Task card #2 of [id-photo](../README.md) — the print sheet: the BLUE
spec photo tiled 8-up (4×2) on the 6-inch sheet (1800×1200), declared
grid geometry (cells 295×413, 20px gutters, 280/177 outer margins) with
white cutting gutters between the cells. The craft: a print sheet reads
as a CUT SHEET (the photos evenly placed, the gutters clean for the
knife).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the T01 blue spec photo (`T01-three-bg/runs/2026-11-15/blue/deliverable.jpg`)
- **Deliverable 交付物:** `deliverable.jpg` — 1800×1200 sheet + `tiling-spec.json`

## Design 设计 (declared)

Cells 295×413: x_i = 280 + i×315 (i=0..3), y_j = 177 + j×433 (j=0,1) —
20px white gutters between, 280/177 outer margins. The spec photo
downscaled 0.3333 per cell (885×1239 → 295×413, exact). The sheet bg
white.

## Acceptance 验收 — `accept/tiling.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1800×1200 |
| 2 | cells ×8 | each cell's bg corners ≈ the blue ±12 |
| 3 | face per cell ×8 | each cell's face window vs the blue spec photo mapped, mean Δ≤10 |
| 4 | gutters | the 3 vertical + 1 horizontal gutter bands read white ≥248 mean |
| 5 | sheet margins | the outer frame band (20px inside the sheet edge) reads white ≥248 |
| 6 | content extent | no photo px outside the declared cells (the sheet bg beyond the grid = clean) |

Human clauses: the sheet reads as a CUT SHEET (even spacing, clean
gutters for the knife, 8 identical photos); nothing cropped mid-face.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
