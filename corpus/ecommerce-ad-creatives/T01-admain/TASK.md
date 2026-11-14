# T01 — 800×800 直通车主图 (paid-ad main creative)

Task card #1 of [ecommerce-ad-creatives](../README.md). Status:
**card + materials + tooling landed 2026-11-14 (autonomous round).**

The conversion composition, straight from the real 900×900 reference
(`../materials/reference/web/admain-square-ref.jpg`): festive
orange frame + white product stage (center-left, the real cutout with a
grounded shadow) + the right GIFT RAIL (超值赠品 header + two gift
cards) + the bottom-left badge cluster (官方正版 flame + 现货速发
ribbon) + the bottom red banner (官方直营 正品保证) + the bottom-right
price wedge (优惠到手价 ¥369.9).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the listing library's registered cutouts
  (`../../ecommerce-listing/T02-transparent/runs/2026-11-08-*/deliverable-transparent.png`)
  + the square reference for structure
- **Deliverable 交付物:** `<stem>.jpg`, exactly 800×800; a VARIANT run
  (sneaker, different copy/price) proves the template

## Acceptance 验收 — `accept/admain.mjs` (declared-spec verification)

`ad-spec.json` declares the frame, stage, rail cards, badge cluster,
banner, price wedge; the instrument verifies render == declaration:

| # | clause | value |
|---|---|---|
| 1 | format + canvas | JPEG, exactly 800×800 |
| 2 | edges | top/left/right strips == frame orange (≤ 10); the bottom edge IS the full-width banner (its red, ≤ 10) |
| 3 | product stage | the stage's white mean == declared (≤ 8) + product presence ≥ 8% of the stage box |
| 4 | product fidelity | the image box's mean == the source cutout composited over the stage fill (≤ 10/channel) |
| 5 | gift rail | the header chip's mean == declared red (≤ 10); each gift card's fill == declared cream (≤ 10); 赠 glyph ink present (≥ 3% per card) |
| 6 | badge cluster | the flame badge's red share ≥ 25% + white glyph ink ≥ 6%; the ribbon mean == declared (≤ 12) |
| 7 | bottom banner | the banner's mean == declared red (≤ 10) + banner glyph ink ≥ 8% |
| 8 | price wedge | red-family share ≥ 40% of the wedge box (text-bearing surface — share, not mean); the price digits' near-white ink ≥ 8% |
| 9 | variant distinctness | the variant run's copy/price slots differ from the standard (declared values differ — verified via the spec, not pixels) |
| 10 | margins | visible content ≥ 6px inside every edge |

Human clauses (the [quality bar](../README.md)): the card reads as a
real 直通车主图 at 100% (price legible, gift rail scannable); the
cutout sits clean on the stage; the festive frame doesn't crowd (the
owner gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`RECORDS.md`.
