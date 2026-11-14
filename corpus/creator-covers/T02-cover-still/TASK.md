# T02 — 全幅剧照封面 (full-bleed still cover)

Task card #2 of [creator-covers](../README.md) — the ref-game-walkthrough
archetype: a full-bleed documentary still, a giant TRANSLUCENT episode
numeral as the anchor, a bold title lockup, one subtitle line. The
craft: the still dominates, the type rides ON it with exactly enough
separation, the numeral reads as a layer of the photo (not a sticker).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-still-hikers.jpg` (1920×1280,
  pexels), archetype reference
  `materials/reference/ref-game-walkthrough.jpg`
- **Deliverable 交付物:** `deliverable.jpg` — 1920×1080 full-bleed cover
  + `still-spec.json` (declared geometry/thresholds)

## Design 设计 (declared)

Cover-crop (rows 100..1180) → full-bleed; a full-canvas `camera-raw`
adjustment layer (exposure −0.7 — the tone device, no scrim asset) puts
the photo into the archetype's dark register; a giant translucent 「3」
(engine text layer, size 620, layer opacity 0.32) anchors the episode;
「绝壁登顶」 size 170 with shadow rides the right slope; 「全程实录 · 第三期」
size 52 finishes the lockup. Text sits right / subjects left — the
photo's own composition mirrored from the reference; the craft (full-bleed
+ translucent numeral + lockup) is the archetype's.

## Acceptance 验收 — `accept/still.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1920×1080 |
| 2 | full-bleed fingerprints ×2 | subject-zone windows match the raw's mapped crop windows under the declared exposure (deliverable mean ∈ [0.40, 0.85]×raw mean — the adjustment's honest band; catches a missing or runaway adjustment) |
| 3 | numeral presence | px lifting ≥30 luma over the raw-mapped mean ≥8% in the numeral window |
| 4 | numeral translucency | ≥235-luma share inside the numeral window <40% — the photo shows through (a sticker fails this) |
| 5 | title ink | near-white ≥15% in the title window |
| 6 | subtitle ink | near-white ≥5% in the subtitle window |
| 7 | safe zone | GEOMETRY on a full-bleed design: every declared text box sits ≥80px inside the canvas (a pixel scan cannot exclude the photo's own bright sky — the honest instrument here) |

Human clauses (the [quality bar](../README.md)): the still dominates
(crop frames the ridge, hikers unobstructed); the numeral reads as a
layer of the photo; the lockup reads at thumbnail size — compared
against the archetype reference, image by image.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder and every
attribution.
