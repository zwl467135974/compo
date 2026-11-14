# T03 — 知识区封面 (knowledge-channel cover)

Task card #3 of [creator-covers](../README.md) — the ref-knowledge-geo
archetype: a full-bleed scene, a bottom scrim carrying the title lockup,
a series badge above the title. The craft: the scene stays the hero
(the scrim only earns the text its contrast), the badge reads as the
channel's brand device.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-mountain-lake.jpg` (1920×1293,
  pexels Moraine Lake), archetype reference
  `materials/reference/ref-knowledge-geo.jpg`
- **Deliverable 交付物:** `deliverable.jpg` — 1920×1080 + `kgeo-spec.json`

## Design 设计 (declared)

Cover-crop rows 150..1230 → full-bleed; a bottom gradient scrim (asset,
y 540..1080, 0 → rgba(0,0,0,0.72)) earns the lockup its contrast; badge
tag 地理志 · VOL.3 (amber asset rect + dark engine text label) at
(130, 590); title 当湖水遇上火山 size 96 at (130, 700); subtitle
带你看懂地球的脾气 size 48 at (135, 845). No tone adjustment this card —
the scene keeps its own register.

## Acceptance 验收 — `accept/kgeo.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1920×1080 |
| 2 | full-bleed fingerprints ×2 | upper-zone windows ≈ the raw's mapped windows (ratio ∈ [0.9, 1.1] — no adjustment declared) |
| 3 | scrim | the deep-scrim window's mean is ≥15 luma UNDER the raw's mapped mean (dark forest base bounds the absolute delta; a no-scrim run measures ~0) |
| 4 | title ink | near-white ≥15% in the title window |
| 5 | subtitle ink | near-white ≥5% in the subtitle window |
| 6 | badge | amber share ≥50% + dark label ink ≥8% inside the badge window |
| 7 | safe zone | declared text/badge boxes ≥80px inside (geometry — the T02 lesson) |

Human clauses (the [quality bar](../README.md)): the scene stays the
hero; the lockup reads at thumbnail size; the badge reads as a brand
device, not a sticker — against the archetype, image by image.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
