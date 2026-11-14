# T02 — 暗底抠图 (dark-bg cutout)

Task card #2 of [product-retouch](../README.md) — the watch leaves the
dark wood for a NEW dark hero field. The craft: bright metal on dark
bg cuts CLEAN (high contrast for the matte), but the FINE bracelet
links and the crown are the halo stress test — a wood-colored fringe
on the metal, or eaten link gaps, shows at zoom. The dark-on-dark
composite also demands the matte keep the watch's own dark dial (a
luma-threshold would eat it — the ML matte's context is the tool).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-watch-dark.jpg` (1600×1064)
- **Deliverable 交付物:** `deliverable.jpg` — 1290×1290 hero + `cut-spec.json`

## Design 设计 (declared)

Dark radial-ish linear field (top [26,30,38] → bottom [52,44,52]);
the watch cutout (matte t0.35 f1 — the lower threshold keeps the fine
links) scaled 0.806, centered vertically (y 216). The raw's watch
extent declared: [200, 100, 1050, 850].

## Acceptance 验收 — `accept/cut.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1290×1290 |
| 2 | field | 3 probes ≈ the declared stops ±12 (corners + mid, outside the watch extent) |
| 3 | watch fingerprint ×2 | dial + bracelet windows vs the raw mapped Δ≤10 (interior px unchanged) |
| 4 | extent holds | crown/lug probes read metal (luma > field+15 — the matte didn't eat them) |
| 5 | NO wood fringe | the 12px band around the watch extent: NO wood-brown outliers (R−B ≥ 40 & R ≥ 70) — the old bg didn't follow the cutout |
| 6 | no eaten gaps | inside the bracelet zone, dark-field px share ≤ 2% (the link gaps kept their depth, not punched to field) |

Human clauses: at zoom the bracelet links read complete (no eaten
gaps, no wood fringe on the metal edges); the watch sits naturally on
the new field.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
