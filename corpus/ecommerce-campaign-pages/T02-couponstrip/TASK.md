# T02 — 优惠券条 coupon strip

Task card #2 of [ecommerce-campaign-pages](../README.md). Status:
**card + materials + tooling landed 2026-11-11.**

The row that converts: a 750×240 mobile coupon-strip module — three
ticket cards (满168减20 / 满388减50 / 满888减120), each a classic
Chinese e-commerce ticket: red-gradient body, side notches where the
dashed vertical separator meets the edges (the tear-off line), the
amount field left of the dash (gold ¥ figure + white threshold line
满X元可用), a gold 领取 button right of it, and a corner 抢 badge. The
ticket vocabulary comes from a REAL tutorial source (the chinaz coupon
template, owner-set 2026-11-11: training materials must be real, never
self-drawn stand-ins — see [../materials/MATERIALS.md](../materials/MATERIALS.md)).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Materials 输入:** `../materials/tutorial/web/` — the segmented
  alpha elements (11 PNG + MANIFEST.json) segmented out of the template's
  flattened composite (the PSD is fake-layered, ISSUES #1), plus the
  full composite as the acceptance reference; the HarmonyOS long-page's
  coupon/benefit rows are the structural reference
- **Deliverables 交付物:** two runs, one canvas 750×240 each:
  - `compose-run.png` (R1) — the strip built from the tutorial's REAL
    elements (import/align/composite: the template-reuse job every
    美工 does)
  - `draw-run.png` (R2) — the strip drawn from scratch with engine ops
    only (rounded bodies, painted notches, dash runs, gold type, badge):
    the 无中生有 rung; no tutorial pixels by construction, calibrated
    visually against the composite reference

## Acceptance 验收 — `accept/strip.mjs` (declared-spec verification)

The generator writes `strip-spec.json` (the DECLARED design: ticket
boxes, notch circles, separator lines, dash params, color wells); the
instrument verifies render == declaration at real thresholds:

| # | clause | value |
|---|---|---|
| 1 | format + canvas | PNG, exactly 750×240 |
| 2 | ticket bodies | each declared box's mean == declared body color (≤ 8/channel) |
| 3 | notches | page bg present at all 6 declared notch circles (r=10) |
| 4 | dashed separators | ink runs alternate with bg along each declared line: ≥ 3 full dash periods, dash/gap widths within ±2px of declared |
| 5 | amount ink | each amount slot's luminance spread ≥ 50; ≥ 60% of ink px in the declared gold hue band |
| 6 | threshold line ink | each 满-slot spread ≥ 40 |
| 7 | button block | each declared button box's mean == declared gold (≤ 8/channel) |
| 8 | badge | the badge box: chromatic red share ≥ 30%; the inner disc (r−4) mean == declared badge red (≤ 8/channel) |
| 9 | row alignment | the three ticket tops (and bottoms) pairwise equal within 2px |
| 10 | margins | visible content ≥ 8px inside every edge |

R1 runs clauses 1, 9, 10 plus per-element fingerprints (each placed
element's mean color == its source PNG's mean, ≤ 6/channel). Human
clauses (the [quality bar](../README.md)): the tickets read as tickets
(notch + tear-dash legible at 100%); R2 delivers the same ticket
vocabulary as the real template (side-by-side vs the composite); the
row is balanced (the owner gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`RECORDS.md`.
