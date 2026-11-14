# RECORDS — T01 单截图合成 执行记录

## 2026-11-14 — run 1: FAIL 7/10 — all three were INSTRUMENT BASELINES

- **gradient probe 2** sat INSIDE the card (645,1400 reads the appshot's
  forest, not the bg) — the probe zones must avoid the card; moved to
  the left margin (60,1400). Fixed in the GEN's spec (the instrument
  reads the spec the generator emits — fixing only one side silently
  re-ran the old probe; both sides carry the declared geometry).
- **corner rounding probe** compared against the TOP gradient stop, but
  the local ramp at that y is [40,78,119] (t≈0.225) AND the shadow's
  blur tail darkens the ring outside the rounding. Re-declared: the
  probe reads the gradient AT THAT Y ±30 (shadow-inclusive band, the
  mechanism commented at the declaration).
- **shadow strip** compared against the GLOBAL bg mean (99) while the
  local gradient at the strip's y is ~137 — brighter than the global
  mean, so the clause was unsatisfiable by construction. Re-declared:
  the LOCAL gradient luma at the strip's y − 6.

## 2026-11-14 — run 2: **PASS 10/10 + human gate PASS**

- Image inspection vs ref-netflix/ref-wechat: the brand gradient reads
  as a brand field; the caption hierarchy (记录每一段山路 dominant, the
  feature line smaller) matches the store convention; the rounded card
  carries the real appshot with clean corners, centered; the shadow is
  subtle and reads at the bottom edge. **Store-grade. Human gate PASS.**

## The ladder 评级

- Composite: **PASS** — brand gradient + engine text caption block +
  rounded card asset (real appshot pixels) + shadow effect at the
  required 6.9-inch store size.

## Lessons (standing practice)

- Probe zones are GEOMETRY: an instrument probe that lands on another
  element measures that element (three clauses died of bad baselines in
  one round — local ramp, not global mean; declared zones, not
  convenient points).
- The declared geometry lives in the GENERATOR's spec — fixing the
  instrument without fixing the emitting side silently re-runs the old
  declaration.
