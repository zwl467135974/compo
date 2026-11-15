# T03 — 黄昏前后对比 (the before/after plate)

The direction's LAST card — the standard archviz-presentation artifact:
the BEFORE (the raw capture) and the AFTER (the full T01+T02 composite:
atmosphere + entourage) side by side at 3200×1100, the declared labels
under each panel, the divider between. The craft: the comparison plate
PROVES the grade — the two panels are measurably different in the
declared grade axes (the warmth, the atmosphere) while the composition
stays identical.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the raw (`materials/raw/raw-villa-day.jpg`) + the T02
  composed deliverable (`T02-entourage/runs/.../deliverable.jpg`)
- **Deliverable 交付物:** `deliverable.jpg` — 3200×1100 + `ba-spec.json`

## Design 设计 (declared)

Panels 1500×1000: BEFORE at (100, 40) — the raw cover-cropped; AFTER at
(1600, 40) — the T02 composite cover-cropped; the divider (x 1550, 2px
[180,178,175]); the labels size 44 dark [50,50,55] centered under each
panel (y 1075); the plate bg [242,241,239].

## Acceptance 验收 — `accept/ba.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 3200×1100 |
| 2 | BEFORE fingerprint | vs the raw's mapped crop mean Δ≤10 |
| 3 | AFTER fingerprint | vs the composed's mapped crop mean Δ≤10 |
| 4 | the grade proven | the AFTER vs BEFORE panels differ: the mid-window |Δluma| ≥ 8 AND the warmth delta (A R-B − B R-B) ≥ 8 (the atmosphere happened) |
| 5 | labels ×2 | dark ink ≥5% per label window |
| 6 | divider | the divider line px ≥180-luma... reads as the declared line color (mean within ±20 of [180,178,175]) |
| 7 | safe zone | panels + labels ≥60px margins (geometry) |

Human clauses: the comparison reads as a PROFESSIONAL presentation (the
panels aligned, the labels clear, the divider subtle) — the grade's
impact visible at a glance.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
