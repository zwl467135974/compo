# T03 — 图文版式 (the photo + caption text plate)

The direction's LAST card — the classic editorial layout: the photo
top full-width, the headline below, the body text lines, the credit
line — a 图文 plate at 1200×800. The text as ENGINE TEXT LAYERS (the
documentation/photo plates are rendered text, not drawn).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the T01 normalized skyline (`T01-normalize/runs/.../skyline/deliverable.jpg`)
- **Deliverable 交付物:** `deliverable.jpg` — 1200×800 + `layout-spec.json`

## Design 设计 (declared)

The photo band 1200×520 (the normalized skyline at scale 0.75, source
rows from y0=60 — the band's row r is source (x0 + r/s, y0 + r/s), the
same mapping the fingerprint uses); the headline 「城市天际线 · 黄昏」
size 56 dark [40,40,44] at (60, 555); the body 2 lines size 28
[95,95,100] at (60, 645) and (60, 690); the credit
「PHOTO · PEXELS · 山雾编辑部」 size 24 [160,160,168] at (60, 748);
the plate bg white.

## Acceptance 验收 — `accept/layout.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1200×800 |
| 2 | photo fingerprint | the photo's window vs the normalized skyline mapped mean Δ≤10 |
| 3 | headline ink | dark ≥5% in the headline window |
| 4 | body ink | gray ≥3% per body line window |
| 5 | credit ink | ≥3% |
| 6 | safe zone | the text blocks ≥40px margins (geometry) |

Human clauses: the plate reads as an EDITORIAL layout (the headline
clear, the body readable, the credit line professional) — the photo
the subject, the text subordinate.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
