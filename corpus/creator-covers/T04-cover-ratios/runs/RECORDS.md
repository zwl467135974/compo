# RECORDS — T04 多比例变体 执行记录

## 2026-11-14 — run 1: FAIL 0/3

- **scrim deltas −52/−23/13** — [skill] two of three declared scrim
  check windows SAT ON THE TITLE INK (the glyphs raised the deliverable
  mean over the raw — negative deltas); the vertical window sat where
  the scrim was weak. Windows re-declared to non-text scrim zones.
- **vertical title ink 3.4% + safe-zone overflow** — [engine-finding →
  ISSUES #14] `direction: "vertical"` (直排, documented in format.md)
  is IGNORED by the CLI text rasterizer — the block rendered HORIZONTAL
  at (900,300), 700px wide, clipped at the canvas. Same class as #12
  (`runs` ignored). Track B row B7. Workaround: a PER-GLYPH layer stack
  (7 single-char layers, x 850, pitch 108) — which IS the 直排 look,
  upright glyphs flowing top-to-bottom.
- **square safe zone** — the (len+1)×1.3 width estimate over-shot the
  tiny canvas; titles now declare boxW (the raster's actual width) and
  the geometry reads it.

## 2026-11-14 — run 2: FAIL 1/3 + THE BATCH VERDICT LIED AGAIN

- square safe zone: pos x 14 < the 16px margin (missed the left edge).
- **the runner printed "T04 BATCH VERDICT: PASS" while the verdict said
  FAIL 1/3** — the grep for `"pass":true` matched a PER-VARIANT pass
  inside the JSON. The T03-export lesson (grep lies) recurred with a new
  face; the durable fix: PARSE the top-level pass with node, never grep.

## 2026-11-14 — run 3: **PASS 3/3, BATCH PASS (parsed)**

- square title moved to (18, 112). All clause sets green.

## 2026-11-14 — human gate: **PASS**

- wide: the peaks band frames well, text left / scene right — a true
  re-composition.
- square: the extreme simplification reads — one idea (peak + 地理志),
  legible at the thumbnail size it exists for.
- vertical: the per-glyph 直排 stack flows down the right side — the
  classic poster composition; badge anchors top-left; balanced.

## The ladder 评级

- Variants: **PASS** — one design system, three declared
  re-compositions, per-variant instruments + a parsed batch verdict.

## Lessons (standing practice)

- Scrim/ink check windows must avoid each other — declare them
  disjoint, or the text ink poisons the tonal clause.
- `direction: "vertical"` joins `runs` as CLI-ignored text features
  (ISSUES #12/#14) — the per-glyph stack is the 直排 workaround until
  B6/B7 land.
- Batch verdicts: PARSE the JSON, never grep — the grep lie has now
  bitten twice (T03-export, T04).
