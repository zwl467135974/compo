# print-design — 海报/包装/画册 direction (deep-study + task inventory)

Direction #14 of the corpus campaign — the print-production shape
(map priority 36: scale 3 × freq 3 × cov 4). The craft: print design
in PS — event/key-visual posters, packaging dielines, brochure
spreads. The FIRST direction whose deliverables are print artifacts:
bleed/safe-zone geometry, print-resolution canvas discipline, dieline
coordinates — every landed direction so far shipped RGB screen
deliverables.

[English](README.md) | 中文同文（双语合一）。

## Spec digest 规范摘要 (2026-11-15 first cut)

- **Print geometry is the register**: a print deliverable declares the
  TRIM size, the BLEED (3 mm convention), and the SAFE margin (the
  live area) — the artwork must cover the bleed fully (no white slivers
  at the trim edge), and nothing critical inside the trim's safe zone.
  Pixels-per-cm (≈118.11/cm at 300 dpi) is the unit bridge.
- **The poster grammar** (from the Spoon Graphics Summer Sounds
  tutorial, the direction's first mining source): full-bleed textured
  background → foreground subject texture (paint strokes) weaving with
  a shape frame → three-tier type (display script accent + bold
  sans headers + tracked-out small caps) → the color set picked FROM
  the artwork. Stylization is EXPECTED here (unlike the wire look) —
  the poster is the look.
- **The dieline vocabulary**: cut lines (full-strength), crease/fold
  lines (dashed), bleed extension on every cut edge, panel dimension
  labels — a packaging flat declares its panels by coordinates.
- **The spread grammar** (画册): a photo crossing the gutter, folios
  in the foot margin, the baseline grid declared per spread.

## Task inventory 任务清单 (serial)

| # | task 任务 | craft 工艺 | engine surface | state |
|---|---|---|---|---|
| T01 | 全出血活动海报 | full-bleed poster: textured bg + subject texture + 3-tier type + safe/bleed discipline | textures, blend, text layers, guides-geometry | **CLOSED 15/15** |
| T02 | 包装刀线版 | a box packaging flat: panels by coordinates, cut/crease vocabulary, bleed on every edge | geometry, strokes, panels | **CLOSED 53/53** |
| T03 | 画册跨页 | brochure spread: cross-gutter photo, folios, grid | layout geometry, text | **CLOSED 16/16** |

**DIRECTION COMPLETE 3/3** (2026-11-15) — the print-production shape
landed: bleed/trim/safe geometry, the cut/crease/slit vocabulary, the
gutter/folio/grid grammar — all declared in px at 150dpi and
instrumented at real thresholds. Standing lessons: the fingerprint
clause composes the DECLARED recipe (invert → blends) into the
expected value; line clauses measure PRESENCE per step (not areal
share); spot-color declarations are picked against the artwork's own
palette; shape graphics go in as assets until B9 lands.

## Materials plan 素材计划

- The Spoon Graphics "Summer Sounds" music-festival poster tutorial
  (blog.spoongraphics.co.uk, May 2016) — the tutorial's own FREE
  sample pack (Acrylic-Toolkit-Sample-Pack.zip: paint textures PNG,
  brushes, vectors) downloads from the tutorial page directly; the
  site's free resources are published for use in personal and
  commercial designs (license label `tutorial-derived`, the author's
  stated terms checked on the tutorial page). The tutorial's final
  poster image = the acceptance reference.
- Subject/material photos beyond the tutorial's own: pexels-license
  photos registered per the standing MATERIALS.md pattern.

## Quality bar 质量标准

[corpus/README.md](../README.md) — the owner's 7-clause bar. Print
adds: the bleed/safe geometry instruments run at real print
conventions (3 mm bleed, the declared safe margin), and the trim-edge
coverage clause (no white slivers at the cut line) is a hard clause.
