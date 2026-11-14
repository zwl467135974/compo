# RECORDS — T01 人像大字封面 执行记录

## 2026-11-14 — plumbing (before run 1)

- the runner cd's into the temp project → `compo new` first (manifest
  missing), and the subject matte's model root resolves CWD-relative →
  `export COMPO_MODELS=$REPO/models` in the runner (documented env var;
  runner bug, not engine).
- the banner tried `layer.fill` (the procedural pixel source) — addLayer
  refuses it: `fill` is a setMask-only source → banner became a
  generator-drawn PNG asset (decorative geometry, not the surface under
  test). The TYPE, by contrast, rides the ENGINE's text layers — this
  direction exists for that surface.
- effects.stroke schema: `opacity` + `inside` are REQUIRED, PS alignment
  is `position` (`align` rejected by validate — the error listed every
  issue at once).

## 2026-11-14 — run 1: FAIL 13/15

- **banner red 37% vs ≥50%** — [skill] the declared strip was too tight:
  measured L2a white ink 31.5% + stroke/shadow dark 29.3% — the glyphs
  genuinely fill 61% of a 545×200 strip. My design arithmetic
  underestimated 130px YaHei bold ink + a 10px outside rim + a 12px
  shadow halo.
- **safe zone 1236 bright px** — [instrument defect] the clause
  contradicted its own TASK.md declaration ("subject full-bleed legal"):
  the bright pixels were the shirt's white diamonds in the BOTTOM bleed
  (x1080..1526, y1000..1080), located by band probe. Fixed by excluding
  the DECLARED subject bleed rect from the band scan — a spec correction,
  not a threshold loosening (text cannot hide there; all text boxes sit
  x≤1040).

## 2026-11-14 — run 2: FAIL 14/15

- banner enlarged (85,530,640,218) + the L2a shadow dropped (stroke-only
  separation — closer to the archetype's flat red strip; the shadow's
  12px 0.6 halo muddied the red). Red measured **50.0%** — a knife-edge
  fail against ≥50 (JSON prints 49.96 as 50.0).

## 2026-11-14 — run 3: **PASS 15/15**

- banner (78,524,655,228): breathing room, red clears the clause with
  margin. Image inspection vs ref-talkshow: two-line hierarchy reads at
  thumbnail size, ONE banner device, amber vs accent, rim separation,
  clean cutout (no wall halo), ribbed panels echo the archetype, face
  inside the safe zone. **Human gate PASS.**

## The ladder 评级

- Cover: **PASS** — engine text layers (CJK, effects stroke/shadow) +
  `setMask subject` (u2net matte) + declared field/banner geometry, all
  clauses at their real thresholds.

## Lessons (standing practice)

- Text-layer ink arithmetic: YaHei bold ink ≈ 25–32% of its bounding
  window at cover sizes — declare highlight banners with ~1.6× the glyph
  box, or measure first.
- The instrument's clauses must implement the TASK.md's declared
  exemptions, not contradict them (the bleed-rect fix).
- Mixed-style lines: the CLI rasterizer degrades `runs` to spec-level
  color (ISSUES #12) — compose per-segment text layers.
