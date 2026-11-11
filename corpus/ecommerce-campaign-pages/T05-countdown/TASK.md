# T05 — 倒计时 countdown module

Task card #5 of [ecommerce-campaign-pages](../README.md). Status:
**card + materials + tooling landed 2026-11-11.**

The urgency band: a 750×300 countdown module styled after the REAL 618
countdown poster source (chinaz #240418066360 — the 最好-clause met in
full: one real source's elements + final result). Green gradient panel
with the grid texture, the vertical 倒计时 CJK lockup (sheared glyphs,
white extrusion), the GIANT digit at scale (black, double white
extrusion layers — the card's craft point: type at scale, digit
styling), the DAY label, three 4-point sparkles, the orbit ellipse, and
the date strip 06.18 开抢. The variant run proves the module template:
digit 5 + purple theme.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Materials 输入:** `../materials/tutorial/web-t05/` (zpsd3685.psd —
  real layer tree: 倒/计/时 text layers, "3" digit layers, texture bg —
  plus the composite as the acceptance reference)
- **Deliverable 交付物:** `countdown-run.png`, exactly 750×300, plus a
  VARIANT run (digit 5, purple theme) proving the module template

## Acceptance 验收 — `accept/countdown.mjs` (declared-spec verification)

`cd-spec.json` declares panel gradient stops, grid pitch, the digit
slot, label boxes, sparkle boxes, extrusion rim:

| # | clause | value |
|---|---|---|
| 1 | format + canvas | PNG, exactly 750×300 |
| 2 | panel gradient | top/bottom band means == declared stops (≤ 8/channel) |
| 3 | grid texture | every sampled pitch column shows the line by LOCAL contrast (line-column lum ≥ neighbor lum + 3 over ≥ 14 of 40 band rows) |
| 4 | giant digit at scale | the ink's vertical extent ≥ 75% of the slot height (shape-agnostic scale test); ink spread ≥ 120 |
| 5 | digit extrusion | white px within the declared offset (12px) of a black stroke ≥ 4% of the slot (calibrated: the real feature measures 6.9–7.1% across themes) |
| 6 | 倒计时 lockup | each of the three stacked glyph boxes: ink share ≥ 8%; the lockup reads sheared (ink centroid shifts down-left per box, ≥ 2px between box tops) |
| 7 | DAY label | ink share ≥ 8% in its box |
| 8 | sparkles | all three declared sparkle boxes contain a black ink cluster (≥ 4% each) |
| 9 | date strip | the strip's ink spread ≥ 40 |
| 10 | margins | visible content ≥ 8px inside every edge |

Human clauses (the [quality bar](../README.md)): the digit reads at
poster scale (not a UI label); the extrusion reads as 3D depth (not a
blur); the module sits in the reference's green/black vocabulary (the
owner gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`RECORDS.md`.
