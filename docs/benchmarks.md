# Per-filter benchmarks and budgets

[English](benchmarks.md) | [中文](benchmarks.zh-CN.md)

The standing rule this doc serves: **performance work happens against
failing budgets, not speculation** (borrowed from the reference project's
methodology, the same standard `scripts/bench-brush.ts` applies to the
brush). Every adjustment kernel and the operator kernels are measured on a
fixed fixture; the recorded medians are the budgets — a kernel that
regresses past its budget on the same machine class is a perf defect to
fix before feature work rides on it.

## Methodology

- `npx tsx scripts/bench-filters.ts [--runs 5] [--doc 2000]`
- Fixture: one deterministic 2000×2000 gradient + seeded-noise plane
  (no NaNs, no flats), every kernel on the SAME plane, per-run fresh copy.
- Metric: median of 5 runs, warm process, one kernel per measurement.
- Baseline machine (2026-11-06): 12th Gen Intel Core i7-12700, Node 22,
  Windows x64. **Re-baseline when the hardware changes** — budgets are
  machine-relative by design.

## Baseline (2026-11-06, i7-12700, median of 5, ms)

| Kernel | 2000×2000 | Class |
|---|---:|---|
| exposure | 6.2 | point · LUT |
| levels | 6.4 | point · LUT |
| curves | 6.4 | point · LUT |
| brightness-contrast | 6.7 | point · LUT |
| threshold | 12.7 | point · LUT |
| posterize | 17.2 | point · LUT |
| invert | 5.9 | point · LUT |
| black-white | 16.2 | point · LUT |
| gradient-map | 57.4 | point · ramp |
| vibrance | 2232 | point · float-math |
| hue-saturation | 1841 | point · float-math |
| selective-color | 4304 | point · float-math |
| color-balance | 2799 | point · float-math |
| photo-filter | 2022 | point · float-math |
| channel-mixer | 1479 | point · float-math |
| camera-raw | 5220 | point · tables |
| calibration | 3945 | point · float-math |
| gaussian-blur | 302 | spatial |
| motion-blur | 1162 | spatial |
| progressive-blur | 603 | spatial |
| field-blur | 610 | spatial |
| tilt-shift | 591 | spatial |
| radial-blur | 1693 | spatial |
| halftone | 64 | spatial |
| add-noise | 35 | spatial |
| grain | 39 | spatial |
| vignette | 46 | spatial |
| bloom | 352 | spatial |
| dither | 45 | spatial |
| scanlines | 9 | spatial |
| tonal-contrast | 92 | spatial |
| rgb-split | 5509 | spatial |
| sharpen | 395 | spatial |
| denoise (median) | 1120 | spatial |
| denoise-nlm | 14050 | spatial |
| lens-correction | 376 | spatial |
| chromatic-aberration | 200 | spatial |
| defringe | 281 | spatial |
| lens-vignette | 910 | spatial |
| contentAwareScale (−60 seams) | 85761 | op |
| patchFill (180×120 hole) | 631 | op |

## What the numbers say (2026-11-06)

1. **The point kinds split into two classes ~300× apart.** The LUT-driven
   kinds (exposure/levels/curves/brightness-contrast/threshold/posterize/
   invert/black-white) run at 6–17 ms per 4 MP; the float-math colour
   kinds (vibrance, hue-saturation, selective-color, color-balance,
   photo-filter, channel-mixer, calibration) run 1.5–5.5 s. The gap is
   the architecture, not accident: the LUT kinds sample closed-form
   tables, the colour kinds evaluate per-pixel RGB↔HSL/ink maths. The
   obvious raise — table-izing the hue-saturation family the same way the
   point kinds are table-ized — is the top item on the perf backlog
   (careful: corpus verdicts like the chroma-based hue rotation and the
   32-bit colorize behaviour must survive; parity gates re-run after).
2. **denoise-nlm (14 s)** and **rgb-split (5.5 s)** are the spatial hot
   spots — NLM's 7×7 search window is the price of the quality; a tiling
   or integral-image pass is where any raise starts.
3. **contentAwareScale is super-linear by design** (each seam walks the
   full energy map): 60 seams ≈ 86 s at 2000². It is an op, not a filter —
   the budget stands as recorded; the seam-count-per-second (≈0.7) is the
   comparable number across document sizes.
4. Everything else sits at ≤1.2 s per 4 MP — inside the interactive bar
   for one-off ops and irrelevant for batch (the agent loop waits once).

## Budget policy

- A kernel's budget is its recorded median on the baseline machine.
- Regression gate: >25% over budget on the same machine class = perf
  defect, fixed before the next feature lands on that kernel.
- Feature additions to a kernel re-run this bench; the budget moves only
  with an explicit re-baseline note in the commit.
- The deep walk (16-bit/EXR float compositor) is file-backed and measured
  by the deep-parity gate's runtime, not here — its kernels share the
  8-bit paths measured above.
