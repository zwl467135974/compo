# T04 — 商品楼层 product floor

Task card #4 of [ecommerce-campaign-pages](../README.md). Status:
**card + tooling landed 2026-11-11 (autonomous round).**

The floor that sells: a 750×544 product floor — four white cards
(2×2), each a real product cutout from the listing direction's
registered Doubao library (headphones/perfume/watch/sneaker — the
latest route, 2026-11-08 runs), with a price tag (big red ¥ figure +
券后 line), a corner badge (直降/HOT/NEW/爆款), and a CTA pill (马上抢).
The module template repeats: the same card anatomy ×4, prices/badges
declared per slot. The structural reference is the registered Tmall
store floors page.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Materials 输入:** `../../ecommerce-listing/T02-transparent/runs/2026-11-08-*/deliverable-transparent.png`
  (headphones/perfume/watch/sneaker-red — registered in the listing
  direction; reused per this direction's materials plan) + the Tmall
  floors reference
- **Deliverable 交付物:** `floor-run.png`, exactly 750×544, plus a
  VARIANT run (same module template, different prices/badges/copy) to
  prove the templating claim

## Acceptance 验收 — `accept/floor.mjs` (declared-spec verification)

`floor-spec.json` declares card boxes, image placements, price slots,
badges, pills:

| # | clause | value |
|---|---|---|
| 1 | format + canvas | PNG, exactly 750×544 |
| 2 | page field | corners == declared (≤ 6/channel) |
| 3 | cards | inner-region mean == declared white (≤ 8/channel); corners show field (r=16) |
| 4 | product presence | each image box: non-field non-white share ≥ 10% (the cutout really renders) |
| 5 | product fidelity | each image box's mean == its source cutout composited over the card fill, same relative window (≤ 8/channel) |
| 6 | price ink | each price slot: red-hue chromatic share ≥ 12% of the slot; the big figure's ink spread ≥ 60 |
| 7 | badges | each badge box: red-hue share ≥ 25%, chromatic-red median == declared (≤ 12) |
| 8 | CTA pills | top-strip mean == declared red (≤ 12) + white glyph ink ≥ 6% |
| 9 | grid consistency | card tops pairwise ≤ 2px per row; column x's ≤ 2px |
| 10 | margins | visible content ≥ 8px inside every edge |

Human clauses (the [quality bar](../README.md)): the floor reads as a
real Tmall/JD floor (module rhythm, price hierarchy); the cutouts sit
clean on white (defringe holds); badges/pills read as campaign
accents (the owner gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`RECORDS.md`.
