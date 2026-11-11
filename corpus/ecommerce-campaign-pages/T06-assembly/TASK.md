# T06 — 整页组装 full-page assembly

Task card #6 of [ecommerce-campaign-pages](../README.md). Status:
**card + tooling landed 2026-11-11.**

The page that ships: the five closed modules assembled into ONE
750-wide long page with a top nav — nav → T01 KV (首屏) → T05
countdown (紧迫感) → T02 coupon strip (利益点) → T03 category grid
(分流) → T04 product floor (转化). The bands butt-join at declared
y offsets; the assembly reuses each module's ARCHIVED deliverable
verbatim (all five runs registered in-repo). The sidecar-spec pattern:
`page-spec.json` declares the module order and band boundaries, and the
instrument fingerprints every band region against its module's own
file — order and boundaries are pinned by pixels, not by trust.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Materials 输入:** the five archived module deliverables —
  `T01-kv/runs/2026-11-09-headphones-yellow-bg/deliverable.jpg`,
  `T05-countdown/runs/2026-11-11-standard/deliverable.png`,
  `T02-couponstrip/runs/2026-11-11-draw/deliverable.png`,
  `T03-categorygrid/runs/2026-11-11-compose/deliverable.png`,
  `T04-productfloor/runs/2026-11-11-standard/deliverable.png`
  (all in this direction, registered by their own cards)
- **Deliverable 交付物:** `page.png`, exactly 750×2134
  (nav 60 + 600 + 300 + 240 + 390 + 544 = 2134)

## Acceptance 验收 — `accept/page.mjs` (declared-spec verification)

`page-spec.json` declares the nav box, each band's module file + y
offset + fingerprint windows:

| # | clause | value |
|---|---|---|
| 1 | format + canvas | PNG, exactly 750×1894 |
| 2 | nav bar | the nav strip's mean == declared white (≤ 6); title ink ≥ 6% of the title box; nav item ink present in each item box (≥ 3%) |
| 3 | band boundaries | at each declared boundary y: the rows above/below DIFFER (mean Δ ≥ 8, a visible module change) OR both equal the declared page field (an invisible butt on the shared field — same-field modules legitimately blend); neither case = a seam defect |
| 4 | band fingerprints | every band: 3 declared window means == the module file's same windows (≤ 3/channel, 1:1 placement) |
| 5 | module order | the fingerprint match is per-DECLARED-order (each band matched against ITS module, so a swapped order fails clause 4 structurally) |
| 6 | page integrity | no band shifts: each band's top row == its module's top row (≤ 2 per-channel at 5 sampled x) |

Human clauses (the [quality bar](../README.md)): the page reads as one
campaign (nav + five modules in the real order, no seams); the bands
sit flush (no gap/overlap drift); the nav reads minimal-clean against
the KV's red (the owner gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`RECORDS.md`.
