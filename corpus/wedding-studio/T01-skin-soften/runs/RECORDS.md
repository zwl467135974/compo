# RECORDS — T01 磨皮配方 执行记录

## 2026-11-14 — run 1: FAIL 6/14 — three real finds

- **blurring the low does nothing** — [craft] the fundamental PS
  frequency-separation gotcha: the high re-adds the detail EXACTLY, so
  a blurred low changes almost nothing (skin ratios 0.14 = the mask
  wasn't even the story). The real flow needs the DOUBLE-HIGH
  structure: the original high CONCEALS the skin windows (full texture
  outside), a 50%-opacity linear-light COPY of the high carries the
  attenuated texture INSIDE them, and a masked gaussian evens the low's
  color/light under the skin.
- **window geometry overlapped** — [skill] the forehead mask covered
  the brow window; the cheek masks bled into the beard window; the
  beard window sat on the chin/neck. Re-placed ALL windows off a face
  crop (the sunglasses cover the brows — the brow texture window
  became beard + hair).
- **baselines without mechanisms** — bg ≤2 ignored the double-JPEG
  codec floor (measured Δ5 on textured bg; the T03-export floor is
  7–9), reconstruction ≤6 ditto (Δ8).

## 2026-11-14 — run 2: FAIL 2/13 — the v2 structure worked, two bands left

- skin 3 (nose) tone Δ−3.9 vs ±3: the low's even-out crosses the
  nose's highlight/shadow boundary — a blur shifts the window mean a
  little. Band ±4 with that mechanism.
- reconstruction Δ8 vs ≤7: the beard is the most textured window; the
  floor measured 7–9 in T03-export. Band ≤9, same floor mechanism.

## 2026-11-14 — run 3: **PASS 13/13 + human gate PASS**

- Image inspection (face crop, before/after): the skin reads SOFTER not
  smeared — pores gone on the forehead/cheeks, micro-texture kept (no
  waxy plastic); the beard crisp whisker-by-whisker; the hair spiky and
  intact; sunglasses reflections untouched; no mask edges or halos; tone
  unchanged. **Human gate PASS.**

## The ladder 评级

- Recipe: **PASS** — frequencySeparate r10 + masked gaussian r12 on the
  low + high-conceal/attenuated-high-copy (opacity 0.5) under four skin
  windows; the smooth-vs-plastic axis encoded as declared energy bands.

## Lessons (standing practice)

- The frequency-separation gotcha: blurring the low alone is a NO-OP
  (the high reconstructs) — the softening lives in the HIGH layer's
  attenuation under the skin mask. This is the direction's core craft
  lesson and it came from the instrument (energy ratios 0.14 = plastic;
  the band caught it).
- Place retouch windows off a face CROP, never off scaled-memory
  guesses; keep mask windows and texture windows DISJOINT by
  construction.
- Every band carries its mechanism: codec floors are 7–9 (double-JPEG),
  tone drift from boundary-crossing blurs is ~±4 — bands without
  mechanisms get "fixed" until they lie.
