# RECORDS — T02 冲印排版 执行记录

## 2026-11-15 — the route + the instrument

- The tiling is PURE PLACEMENT (no pixel ops) — the gen renders the
  deliverable directly (declared in TASK.md; the engine apply/render
  would add nothing).
- The instrument: per-cell bg corners ≈ blue ±12 + the face window vs
  the spec photo mapped ×3, mean Δ≤10; the gutters + the sheet margins
  read white; no content beyond the grid.

## 2026-11-15 — the two FAIL rounds and their honest finds

- run 1 crashed 3×: the same missing-arg `get()` family (three sites in
  a fresh file — the recurring lesson now visible at write time), W/H
  undefined in the instrument scope, and the instrument's architecture
  was wrong for a single-sheet card (iterating stems where the run dir
  has none) — rewritten to the single-project mode (T01's shape).
- run 2 FAIL: the gutter bands SAMPLED THE CELLS — the bands were
  centered on the grid boundaries, so half of each band read the cells'
  dark photo pixels (189/114). Fixed: the bands sit STRICTLY inside the
  20px gutters (cell edge +4, gutter −4).

## 2026-11-15 — final: **PASS 21/21 + human gate PASS**

- The sheet: 8 identical blue spec photos in a clean 4×2 grid, 20px
  white gutters, even margins — reads exactly as a professional cut
  sheet. **Human gate PASS.**

## The ladder 评级

- 排版: **PASS** — declared grid geometry (cells 295×413, dx 315, dy
  433, margins 280/177), pure placement, measured per cell + gutter +
  margin bands.

## Lessons (standing practice)

- A band clause samples STRICTLY INSIDE the feature it names — bands
  centered on boundaries read the cells they're supposed to exclude.
- The instrument's ARCHITECTURE must match the deliverable's shape
  (single-sheet cards take a single-project instrument; the
  stems-iteration shape silently found an images/ directory and ran
  garbage checks against it).
- Pure-placement cards: the gen renders the deliverable directly — the
  engine apply/render adds nothing and the runner says so (declared).
