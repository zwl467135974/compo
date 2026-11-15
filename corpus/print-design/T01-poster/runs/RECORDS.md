# RECORDS — T01 全出血活动海报 执行记录

## 2026-11-15 — run 1: **PASS 15/15**（首跑即绿）

- The direction's FIRST deliverable: the Spoon Graphics Summer Sounds
  grammar rebuilt at PRINT discipline — the bleed canvas 1276×1790
  (A4 trim 1240×1754 + 18px bleed ≈3mm), the inverted-teal painted
  background (mercury-rising + `invert`: the red paint → teal, the
  white paper → deep navy), the paper grain multiply at 60%, the
  orange acrylic sweep (summer-harvest, 1.05×, +22° cw, lower-left),
  the white 24px square frame weaving with the sweep (a `setMask
  region invert` erase where the paint crosses — the paint reads OVER
  the frame there), and the three-tier type (badge disc + SS·16 /
  tracked PRESENTS / 3-line bold-caps headline / Mistral script 2016 /
  the 2×3 artist columns with divider bars) — every text block an
  ENGINE TEXT LAYER.
- Two mid-run fixes (both skill-side, pre-verdict):
  1. shape-only layers (`kind: "image"` + `shape`, no imageFile) are
     rejected by apply — the editable-shape rasterization rides the
     editor's shape tool only → the generator draws the frame/badge/
     divider graphics into PNG assets (the corpus's proven asset
     route) and keeps the weave as a setMask op. Recorded as ISSUE
     #17 + Track B B9.
  2. the bg fingerprint clause initially measured the raw inverted
     luma and failed at Δ17.3 — the declared paper multiply darkens
     the delivered bg BY DESIGN; the instrument now composes the
     declared recipe (invert → paper multiply) into the expected
     value. The clause measures the DECLARED composition, so the
     recipe declaration (paper.scale/xoff/yoff/opacity) had to land
     in the spec alongside the placement.
- All 15 clauses at real thresholds: dims exact; bleed ring luma
  <245 per edge (no white slivers at the trim line); the bg
  fingerprint through the declared recipe (|Δluma| ≤12) + the teal
  band (R−min(G,B) ≤ −30); the sweep orange ≥8% with R−B ≥60 in two
  windows; the frame edges white ≥40%; headline ink ≥8%; the small
  tiers ≥2%; every type block inside the 10mm safe window.
- Self-inspection (the unattended gate, at the human clause's rigor):
  the plate reads as a print-ready event poster at a glance — the
  sweep energetic, the type hierarchy clean, the frame weave visible,
  the palette picked from the artwork (teal/orange/navy). Honest
  deltas vs the tutorial reference: the navy zones are deeper than
  the reference's overall-bright field (the invert recipe's honest
  outcome — the tutorial lightens further; undeclared, unchased),
  and FESTIVAL's descender zone kisses the 2016 ascenders tighter
  than the reference. OWNER REVIEW WELCOME — the gate judgment here
  is the run's own, recorded as such.

## The ladder 评级

- 全出血海报：**PASS** — the print geometry (bleed/trim/safe) is the
  register and the composition is fingerprint-pinned through its own
  declared recipe.

## Lessons (standing practice)

- **The fingerprint clause must compose the DECLARED recipe**: any
  adjustment/blend between the source and the delivered pixels goes
  into the expected value, not into a loosened threshold.
- **Shape graphics go in as assets** (until B9 lands): draw → PNG →
  import; keep anything mask-shaped as a real mask op.
- Print units: declare TRIM/BLEED/SAFE in px in the spec once; every
  clause and the generator read the same constants — the 3mm bleed
  (18px @150dpi) and the 10mm safe (59px) came from one table.
