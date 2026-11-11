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
| vibrance | 1170 | point · float-math |
| hue-saturation | 465 | point · float-math |
| selective-color | 285 | point · float-math |
| color-balance | 119 | point · float-math |
| photo-filter | 955 | point · float-math |
| channel-mixer | 33 | point · float-math |
| camera-raw | 4840 | point · tables |
| calibration | 412 | point · float-math |
| gaussian-blur | 302 | spatial |
| motion-blur | 1162 | spatial |
| progressive-blur | 603 | spatial |
| field-blur | 610 | spatial |
| tilt-shift | 591 | spatial |
| radial-blur | 1693 | spatial |
| wave | 1684 | spatial |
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

## 2026-11-09 — wave joins the table

`wave` measured 1684 ms / 4 MP (median of 5, the same fixture) — that is
its budget. The kernel rides the seeded-generator displacement (photocraft
formula set, MIT): the cost is N shape evaluations + a nearest remap per
pixel, so it scales linearly with generators.

## Re-baseline 2026-11-06 (2) — the colour-kernel scalarization

The float-math colour kernels were allocation-free scalar rewrites with
exact 256-entry decode LUTs where the input is an integer sample
(color-balance's balanceGamma, photo-filter's srgbToLin decode, vibrance's
decode) — the same expressions in the same order, tuple/closure
allocations removed; bits don't move (the rust-parity gate re-ran 0-delta
against the untouched Rust engine, npm test 285 ok, deep parity 16/16).
Class total 18.6 s → 3.4 s: channel-mixer 45×, color-balance 23×,
selective-color 15×, calibration 10×, hue-saturation 4×, photo-filter
2.1×, vibrance 1.9×, camera-raw 1.08× (its trilinear chain was already
the tuple-free rewrite's only win). Untouched kernels re-measured at
baseline the same hour — the machine was noise-free for the final run.

## What the numbers say (2026-11-06)

1. **The two point classes have closed most of the gap.** The LUT-driven
   kinds run 6–17 ms per 4 MP; the colour kinds, after the scalarization
   re-baseline above, run 0.03–1.2 s — the residuals are vibrance's and
   photo-filter's per-pixel linToSrgb pow chain and camera-raw's
   trilinear evaluation (a register-level raise, diminishing returns).
   The corpus verdicts (chroma-based hue rotation, the 32-bit colorize
   behaviour) survived untouched — parity gates prove it.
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

## Probe benchmarks (2026-11-09, i7-12700, median of 5, ms)

The agent's verification loop (apply → render → probe) lives or dies on
probe latency, so the probe path is budgeted like the kernels:
`npx tsx scripts/bench-probe.ts [--runs 5]`. Fixture: a deterministic
60-layer 1600×1200 stack twice — kernel-free (the sparse-eligible shape)
and with adjustments + an effect (the full-render fallback) — plus the
real corpora. The tier table is the agent-facing reality: a fresh revision
probes with corner asks (a 4%-of-canvas bbox).

| fixture | load | decode | compose | readout | probe e2e (full render) |
|---|---:|---:|---:|---:|---:|
| stress kernel-free (60 img) | 5.3 | 4.8 | 46.2 | 3.2 | 72.2 |
| stress spatial (60 img + curves + blur + shadow) | 3.6 | 4.5 | 278 | 3.9 | 261 |
| demo/sunset.compo (512×512) | — | — | — | — | 30.6 |
| cases/parity-opaque.compo (128×128) | — | — | — | — | 2.2 |

| tier (corner asks) | kernel-free | spatial | budget |
|---|---:|---:|---:|
| cold full render (+ sidecar write) | 72.2 | 261 | ≤ 320 (spatial) |
| cold sparse region | 14.1 | — (refused) | ≤ 25 |
| warm memo hit | 6.0 | 4.7 | ≤ 12 |
| sidecar hit (fresh process) | 15.6 | 19.1 | ≤ 30 |

The tiers (src/probe-cache.ts): the composite is content-keyed — sha256
over the manifest bytes plus the mtime:size stamps of every referenced
render input — so a hit is a revision match, never a timestamp guess. The
in-process memo serves the MCP server's long-lived session; the CLI's
one-shot processes share a raw RGBA sidecar (u32 w + u32 h + pixels,
COMPO_PROBE_CACHE, default ~/.compo/probe-cache, ≥1 MP documents, 1 GB
FIFO-pruned). The sparse path composites ONLY the asks' bounding region
when the stack carries no spatial kernels (no adjustment layers, no
effects, no masked groups — a folder mask stretches to the CANVAS bounds,
which is canvas-relative, not shift-invariant) and no deep assets (the
float walk has no region mode). The corner-ask economics: a revision bump
between probes is the common agent shape, and sparse turns a 72 ms probe
into 14 ms on the kernel-free stacks; memo hits answer repeated probes of
one revision in ~5 ms regardless of kernel cost (261 → 4.7).

Two recorded findings shaped the design: a real composite encodes to PNG
in ~310 ms at 1.9 MP — MORE than the render — so the sidecar stores raw
pixels (~15 ms written, ~15 ms read, exactness constructive); and the
sparse path is bit-exact by construction (the region-shifted manifest
moves only transform and maskPlacement — everything else in the 8-bit
walk is per-pixel), proven by the cross-path equality test.

## Deep probe tiers (2026-11-09, i7-12700, median of 5, ms)

B4's sparse-raster-reads round extends the sparse path to the float walk:
a deep probe (deep: true) now composites ONLY the asks' bounding region
through the same region-shifted manifest as the 8-bit tier — the float
walk is document-space per-pixel everywhere (flatten/blend/clip/live-mask),
so the shift is exact by construction; the refusal set is identical
(adjustments — their geometry is canvas-relative (vignette centers, mask
stretch) —, effects, masked groups). deepcompose.ts itself is untouched:
the shift lives entirely in the probe's manifest, so the shared full-render
path (and its Rust mirror) sees no change.

New fixture: three 16-bit layers at 2000×1400 (one full-canvas), the
`stress deep` row. The cost structure this exposes:

| stress deep | ms |
|---|---:|
| decode — one big 16-bit PNG through decodePng16 (cold) | 1097 |
| composeDeep, full walk | 382 |
| probe cold full | 1469 |
| probe cold sparse (fresh revision — decode forced) | 1125 |
| probe sparse, warm decode (MCP session shape) | 22.9 |
| probe warm (memo) | 1.17 |

Budgets: deep sparse-warm-decode ≤ 40 ms; deep memo hit ≤ 3 ms; the
8-bit tier budgets from the previous section stand.

**decodePng16 rebuilt (2026-11-11, D-perf items 1+2).** The old record
(≈1.1 s for one 2000×1400 noisy 16-bit asset) measured a slower state; on
this box the same fixture's honest stage profile was inflate 16 ms +
per-byte unfilter 79 ms + closure assembly 17 ms ≈ 112 ms — so the
per-stage rebuild targeted the JS stages and the region case, and
delivered:

- **bulk assembly**: rows copy into a Uint16Array's storage then swap
  pairs in one typed pass (no per-sample closures);
- **row-range decode** `decodePng16(png, { rowStart, rowEnd })`: the
  streaming inflate (`zlibInflateHead`) ABORTS once the range's bytes are
  out — the rest of the stream costs nothing — and only the range
  assembles;
- **the sparse deep probe now decodes only the region's rows**: the
  region maps into each 16-bit asset's rows through the layer transform,
  `DeepAsset` carries rowStart/virtualHeight, and the deep walk samples
  through the virtual height (a row-range decode verified bit-equal to a
  full decode — test/deep-row-range.test.ts);
- honest non-wins kept out: concurrent full decodes measured NO
  wall-clock win (the stream dispatch serializes what the threadpool
  parallelizes) — preload stays sequential; a lone full decode stays on
  inflateSync (streaming is ~1.4× slower for one buffer).

Same-fixture measurements: full decode 112→138 ms class (within run
noise — the JS stages were already minority cost on this box), a
top-300-row range decode 62 ms (≈2.5× less inflate), and region probes
on tall assets now scale with the region's depth instead of the image
size. decodePng16 remains the cold-deep cost center when assets are
huge, but the lever now exists where a workload needs it.
