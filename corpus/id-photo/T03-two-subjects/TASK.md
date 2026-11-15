# T03 — 双人批量 (two-subject batch)

The direction's LAST card — the batch: TWO subjects (the man on gray,
the woman on white — different bg luminances exercise the matte's two
regimes) × THREE bg colors = six photos in ONE pipeline invocation,
per-photo declared specs (the crop geometry is PER-SUBJECT — the heads
sit at different raw positions) + a parsed batch verdict.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-man-gray.jpg` + `materials/raw/raw-woman-white.jpg`
- **Deliverable 交付物:** `photos/{man,woman}-{white,blue,red}/deliverable.jpg`
  ×6 + per-photo spec + a parsed batch verdict

## Design 设计 (declared)

Per-subject crop geometry (the heads at different raw positions):
man — crown 270, chin 1230, center x 800 → crop region 1106×1548 at
(247, 84) s0.8; woman — crown 370, chin 1140, center x 660 → crop
region 1242×1242... declared in the table; the crown band verifies each
placement (a misplaced geometry FAILS the crown clause — the geometry
and its verification are the same numbers).

## Acceptance 验收 — `accept/batch.mjs <photos-root>`

Per photo (T01's clause set): dims; bg corners ±12 (white ≥250); face
fingerprints ×2 mean Δ≤10 (per-subject windows); crown band [8%, 20%];
no white fringe on blue/red (0 px at the declared head-side bands);
face energy ≥0.85× of the page-resampled baseline. BATCH verdict parsed.

Human clauses: six photos read as one studio session (the same register
per bg color across both subjects); edges clean at zoom on both
bg-luminance regimes.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
