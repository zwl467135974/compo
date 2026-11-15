# T01 — 全出血活动海报 (the full-bleed event poster)

The direction's FIRST card — the Spoon Graphics Summer Sounds poster
grammar rebuilt as a compo document at PRINT discipline: A4 trim
+ 3 mm bleed + the safe zone, the painted background full-bleed, the
orange acrylic sweep, the white square frame weaving with the paint,
the three-tier type (bold caps headline / script year accent /
tracked-out caps + the artist columns). The tutorial's final poster
image is the acceptance REFERENCE (the craft, not a pixel clone).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the Spoon Graphics Acrylic sample-pack textures
  (the tutorial's own free download, `tutorial-derived`) in
  `materials/raw/`
- **Deliverable 交付物:** `deliverable.jpg` — the bleed canvas
  1276×1790 (A4 trim 1240×1754 + 18px bleed on every side)
  + `poster-spec.json`

## Design 设计 (declared)

- The canvas IS the bleed box: trim window [18, 18, 1240, 1754];
  safe window [77, 77, 1122, 1636] (10 mm inside the trim).
- Background: a teal/blue paint texture from the sample pack,
  cover-placed full-bleed (declared fingerprint window vs the source).
- Subject: an orange acrylic stroke PNG, rotated ~−20°, sweeping from
  the lower-left; declared placement (x/y/scale/rotation) instrumented
  by REGION statistics (orange share + R−B bands in declared windows).
- The frame: a white square outline (stroke ~24px) overlapping the
  sweep; the weave = a mask on the frame layer where a declared paint
  region crosses (the paint reads OVER the frame there).
- Type (all engine text layers, white): the badge circle text top
  center; 「P R E S E N T S」 tracked caps; headline 3 lines bold caps
  「SUMMER / SOUNDS / FESTIVAL」; the year accent 「2016」 script
  (Segoe Script); the artist list 2×3 with divider lines.
- Palette picked FROM the artwork: bg teal (declared band), paint
  orange (R>G>B, R−B ≥ 60 in the sweep windows).

## Acceptance 验收 — `accept/poster.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1276×1790 |
| 2 | bleed coverage | no white slivers: every edge's outer ring mean luma < 245 |
| 3 | bg fingerprint | the bg window vs the source mapped THROUGH the declared recipe (invert → paper multiply), mean \|Δluma\| ≤12 |
| 4 | paint sweep | orange share ≥8% in the declared sweep windows, R−B ≥60 |
| 5 | frame stroke | white coverage ≥15% along each declared frame edge window |
| 6 | headline ink | white glyph share ≥8% in the headline window |
| 7 | type discipline | the tracked caps + artist columns' ink present (≥2%) |
| 8 | safe zone | every type block's declared box inside the safe window (geometry) |

Human clauses: the plate reads as a PRINT-READY event poster at a
glance — the paint sweep energetic, the type hierarchy clean, the
frame weave visible; the tutorial reference judged side by side
(the grammar, not the pixels).

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
