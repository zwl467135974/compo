# T03 — 分类入口 category grid (金刚区)

Task card #3 of [ecommerce-campaign-pages](../README.md). Status:
**card + materials + tooling landed 2026-11-11 (autonomous round).**

The campaign page's navigation row: a 2×4 entrance grid (金刚区) — eight
170×150 white tiles on the warm field, each carrying a REAL designer
icon element (letter-badge circle family + baked CJK label) and an
engine-drawn CTA pill, icon/title/CTA consistent across the row. The
structural reference is the REAL JD app home's production 金刚区; the
element source is the designer showcase's single-family card (10 tiles,
8 used). R2 draws the grid from scratch: geometric icon marks + engine
titles — the 无中生有 rung.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Materials 输入:** `../materials/tutorial/web-t03/tiles/` (10 alpha
  tiles, one family) + `../materials/reference/web/jd-app-home-jingang.png`
  (structural reference) + `jingang-iconset-showcase.jpg` (the showcase
  the tiles come from)
- **Deliverable 交付物:** `grid-run.png`, exactly 750×390

## Acceptance 验收 — `accept/grid.mjs` (declared-spec verification)

The generator writes `grid-spec.json` (tile boxes, element placements,
pill boxes, colors); the instrument verifies render == declaration:

| # | clause | value |
|---|---|---|
| 1 | format + canvas | PNG, exactly 750×390 |
| 2 | page field | corner/band means == declared (≤ 6/channel) |
| 3 | tile cards | each box's inner-region mean == declared white (≤ 8/channel) |
| 4 | tile corners | field visible at each tile's 4 corner probes (r=14 rounding) |
| 5 | element fingerprints | each placed tile's inset-box mean == its source composited over the declared tile fill, same relative window (≤ 8/channel) |
| 6 | element scale | placed heights == declared (± 1px); same family pitch |
| 7 | CTA pills | each pill's top-strip mean == declared red (≤ 10/channel) + white glyph ink ≥ 6% of the pill box |
| 8 | grid consistency | tile tops/bottoms pairwise ≤ 2px per row; column x's pairwise ≤ 2px |
| 9 | margins | visible content ≥ 8px inside every edge |

Human clauses (the [quality bar](../README.md)): the grid reads as a
real 金刚区 (consistent family, even rhythm); the real icons sit clean
on the white tiles (no keying halos); the CTA pills read as the
campaign accent (the owner gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`RECORDS.md`.
