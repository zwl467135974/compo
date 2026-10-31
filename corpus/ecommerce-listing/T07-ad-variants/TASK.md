# T07 — ad variants 推广图变体

Task card #7 of [ecommerce-listing](../README.md) — serial after T06
([PROGRESS.md](../PROGRESS.md)). Status: **closed 2026-10-31 — 15/15 PASS.**

推广图: small fast creatives (400×400) for paid placements — the SAME
product across N variants with different bg/copy emphasis, produced at
speed. The task proves VARIANT CONSISTENCY: one product, N looks, and the
instrument verifies the product layer is pixel-identical across variants.

## Task 任务

- **Input 输入:** the T02 transparent cutout + 3 promo configs per material
  (bg color + promo copy: 直降/首发/赠品 angles)
- **Deliverable 交付物:** per material, 3 × `<stem>-<a|b|c>.jpg` 400×400,
  same subject layer transform, different bg/copy
- **Template 模板:** `tools/variant-ops.mjs` (agent-side text rasterization
  per F11)

## Acceptance 验收 — `../accept/variants.mjs`

| # | clause | value |
|---|---|---|
| 1 | format + size | 3 JPEGs, exactly 400×400 |
| 2 | margins | visible content ≥ 8px inside every edge (per-variant bg reference) |
| 3 | text ink | every declared text region spread ≥ 60 |
| 4 | consistency 一致性 | the subject bitmaps (drawn through each variant's subject transform) hash IDENTICAL across the 3 variants — one product, N looks |
| 5 | variants differ | the 3 bg colors pairwise distinct (they are 3 creatives, not 3 copies) |

## Ladder results (2026-10-31) 战报

5 materials × 3 variants = **15/15 PASS** (per-material verdicts in
runs/RECORDS.md). watch/urban: carried skips (F3/F5/F7).

## Outcome 结果

**T07 CLOSED — the ecommerce-listing direction's task queue is COMPLETE**
(T01–T07, every usable material through every task). Watch/urban remain
attributed skips until F3/F5/F7.
