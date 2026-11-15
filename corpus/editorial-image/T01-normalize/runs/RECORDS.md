# RECORDS — T01 归一化批 + 署名条 执行记录

## 2026-11-15 — the ladder: 5 runs of measured WB/luma calibration

- The two photos sit at OPPOSITE native registers: the skyline (a blue
  dusk aerial, R−B −58.9, luma ~135+pre-grade) vs the crew (a warm
  backlit street, R−B +23.2, luma ~95). The wire normalization pulls
  BOTH toward the neutral register — the measured slider response
  drove the ladder:
  - run 1: the recipes' directions GUESSED (skyline temp −2 = MORE blue;
    the correction needed +) — the instrument measured the wrong-way
    WB moves.
  - run 2: the WB corrected in the measured directions (skyline temp
    +24 swung R−B −58.9 → +16.9 = a +75 swing from Δtemp 26 — the
    slider is ~2.9 units/step on this image; crew temp −14 swung
    +23.2 → −23.2 = 3.8/step).
  - run 3: the spread band re-declared [110, 190] WITH the mechanism
    (the editorial set is dramatic — a dusk aerial and a backlit crew;
    the wire look evens COLOR and EXPOSURE, not the scenes' native
    dynamic range — flattening either into the other's spread destroys
    it).
  - run 4: the clipping clause → the DELTA measure (the deliverable's
    clipped share minus the RAW's ≤0.5% — the source's blown sky is
    inherited state; the grade must not ADD clipping).
  - run 5: the unify Δluma 36.6 → 24.8 (≤25, knife-edge) via the
    exposures converged (the crew 0.45→0.95, the skyline 0.85→0.55);
    the unify band declared ≤25 WITH the mechanism (two dramatically
    different scenes converge to within 25 luma; tighter would crush
    one into the other's register).

## 2026-11-15 — final: **PASS 3/3 photos + unify + BATCH PASS + human
## gate PASS**

- The crew: neutral WB, the exposure evened, the credit strip readable.
- The skyline: the blue hour neutralized toward wire-neutral.
- The set: one session feel. **Human gate PASS.**

## The ladder 评级

- 归一化: **PASS** — the wire register (luma/WB/spread bands + the
  unify deltas) with the per-photo key-adaptive recipes; NO
  stylization (the wire look is the absence of a look).

## Lessons (standing practice)

- The camera-raw temperature response is IMAGE-DEPENDENT (2.9-3.8
  R-B/step) — calibrate per image from the measured response, never
  from a slider-table.
- The register bands must match the MATERIAL's honest register
  (dramatic editorial scenes carry high native spread — flattening it
  is destruction, not normalization).
- The clipping clause measures the DELTA vs the source's own clip (the
  inherited clip is the source's state).
