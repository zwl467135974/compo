# T07 — 主题换肤 theme variants

Task card #7 of [ecommerce-campaign-pages](../README.md). Status:
**card + tooling landed 2026-11-11.**

The same layout re-skinned — the direction card's craft point:
**batch recolor ops, hue-targeted swaps** through the engine's own
`color-replace` stroke kernel (Chebyshev match + soft tolerance tail,
`hue` mode keeps every pixel's saturation/luminosity/texture and moves
only the hue). Two themed runs over the T06 assembly:

- **A. 双11 purple/blue** — KV + coupon reds → deep violet, countdown
  green → blue, prices/nav title → violet accent, warm field → cool
  field; KEPT: the gold KV lockup, the real icon tiles, the product
  photos, the semantic badge colors (green/orange stay).
- **B. 年货节 crimson** — applied ON TOP of A's deliverable: violet
  zones → crimson, blue → crimson, field back to warm. Proves the swap
  pipeline composes.

Content assets (icons, photos, gold) are deliberately untouched — that
is what a real 主题换肤 does: skins swap, content stays.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Materials 输入:** `../T06-assembly/runs/2026-11-11/deliverable.png`
  (the assembled 750×2134 page) — the layout carrier
- **Deliverables 交付物:** `theme-a.png` (双11) and `theme-b.png`
  (年货节, from A), each exactly 750×2134, layout identical

## Acceptance 验收 — `accept/theme.mjs` (declared-spec verification)

`theme-spec.json` declares per-zone swaps {selection, from, to, mode,
tolerance} + kept windows + layout carriers:

| # | clause | value |
|---|---|---|
| 1 | format + canvas | PNG, exactly 750×2134 |
| 2 | swapped zones hit | each swap zone: the px in the declared TO-hue family (±25°, chromatic) ≥ 40% of the zone |
| 3 | no old-hue residue | each swap zone: px in the declared FROM family ≤ 5% |
| 4 | kept windows | every kept window's mean == the source page's same window (≤ 3/channel) — gold/icons/photos/badges untouched |
| 5 | layout identical | each band's top-row samples == the source page's (≤ 2); canvas dims == source |
| 6 | structure carriers | white card fields stay white: floor/grid card windows == source (≤ 3) |

Human clauses (the [quality bar](../README.md)): the page reads 双11
(not a tinted 618 — the surfaces swap coherently); the kept content
doesn't look recolored (icons/photos stay natural); theme B reads
年货节 crimson (the owner gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`RECORDS.md`.
