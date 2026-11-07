# The defect ledger — the production-run aggregation (2026-11-07)

Every failure across the unattended run, attributed. Software defects are
the engine/product fixes owed; skill defects are the training items.

## Software defects (the engine/product fixes owed)

*(none open — see S1's resolution below)*

### S1. portrait-001 FAIL — RESOLVED 2026-11-07: NOT a software defect; the instrument manufactured the FAIL
- **Recorded symptom** (the production run): the denoise-nlm adjustment
  layer moved the composite by mean 1.06/255 between strength 0 and 100
  (preserveDetails 0), and the cheek Laplacian dropped only ~7% — "the
  8-bit application is a near-no-op" (suspect: adjustments.rs:2080).
- **The fix-phase re-attribution — the engine is healthy.** The NLM
  kernel (both the TS mirror and engine-rs's line-identical copy) was
  verified in isolation and through the composite:
  - the raw algorithm on ±20 uniform noise at strength 100/pd 0 moves
    mean 9.80/255 (the box-average prediction ~0.8σ);
  - on the card's own material the algorithm takes the cheek Laplacian
    9.5 → 1.6 (83% down, the ≤0.75× criterion crushed);
  - through the composite: the doc-space cheek Laplacian is 4.0 at
    strength 0 and 1.2 at strength 100/pd 0;
  - a fresh render of the card's ops is byte-identical to the committed
    deliverable (mean|Δ| 0.00), which measures 1.3/1.4 — PASSING.
- **The real defect: two instrument bugs** in
  `scripts/task-accept-portrait001.ts`:
  1. `lapMean`'s horizontal-neighbor luminance read scrambled bytes —
     the left neighbor's channels were (prev alpha, prev R, prev B) and
     the right's (cur G, next G, cur alpha) instead of the neighboring
     pixel's RGB. This inflated the metric ~4× on both sides and masked
     the smoothing. Byte-exact reproduction: base 39.3 (the recorded
     number) and deliverable 36.3 (recorded 36.6) — the FAIL was
     manufactured, not measured.
  2. The criterion's baseline (the raw base material) is not the
     comparable frame: the 1.35× upscale's own resampling already drops
     the cheek Laplacian to 0.41×, so the criterion passed vacuously
     even with the denoise layer OFF. The baseline is now the
     **no-adjustment composite** built in-instrument (the base through
     the same crop mapping) — the criterion isolates the denoise
     layer's contribution and discriminates: the no-NLM composite FAILs
     at 1.05×, the real deliverable PASSes at 0.33×.
  - Additionally the clipping criterion's zero tolerance failed on 4 px
    of eye-catchlight specular (0.0035% of the face) — calibrated to
    ≤ 0.01% (a real blowout clips by the thousands).
- **Resolution**: the instrument fixed (channel offsets, the no-adj
  baseline, the clipping tolerance); TASK.md criteria 2/5 re-worded;
  the card re-ran **PASS 7/7**; the engine was never touched. The
  "denoise-nlm near-no-op" belief is retracted — the deep/16-bit note
  and the 8-bit path are both verified sound.
- **Reproduce** (for the record): `git show 6197923:scripts/task-accept-portrait001.ts`
  on `cases/task-corpus/portrait-001` — prints base 39.3 → deliverable
  ~36-46 FAIL.

## Card-production defects (caught and fixed IN-RUN — the lessons)

| card | defect | the lesson |
|---|---|---|
| ecom-002 | the accept script probed captions in MATERIAL space, not the placed DOC space | acceptance probes always run in the deliverable's coordinate frame |
| ecom-002 | the page height (1320) ≠ the module stack (1220) | the canvas = the sum of the modules; no orphan margins |
| ecom-002 | the detail-b caption material had no dark text | a "text band" material must carry the text |
| ecom-003 | the subject bbox scanned the badge/ribbon corners (share 0.94) | the subject probes exclude the overlay corners |
| ecom-003 | the ribbon probe mixed the transparent corner's bg | probe fully-inside regions; the RGBA corners composite the bg |
| ecom-003 | the A/B identity check crossed the cutout's semi-transparent edges | the identity check probes the OPAQUE interior |
| ecom-004 | the structural criterion used Rec601-luma stddev | hue rotation keeps HSL S/L, NOT luma — the chroma-based structural metrics |
| archviz-001 | the vignette radial direction inverted twice (the stacked-ellipse draw order: large-dark FIRST; the ellipse must cover the rect corners) | the overlay geometry must be verified against the probe points before scoring |
| archviz-001 | the probes hit the windows (the center ref), compared the tint against the intrinsically-blue sky, used strip-space coords | the probe placements: away from the detail regions, against the RAW baselines, in the doc frame |
| print-001 | the TIFF magic read ignored the byte order | II* = LE; read per the byte-order mark |
| uiicon-001 | the source art wasn't bbox-centered (asymmetric by design) | the export convention centers the BBOX — the trim-center post-process |
| uiicon-001 | the pairwise hue threshold (60°) mis-flagged red-vs-gold (48°) | perceptual distances ≠ raw hue deltas; calibrate per the palette |
| gameui-001 | the corner check's row index dropped the y0 offset (bl/br read the TOP rows) | the mapped-rect probes: every offset enters every term |
| gameui-001 | the double-transparent pixels' undefined RGB tripped the comparison | skip where both alphas are 0 |
| brand-001 | the edge criterion compared raw-on-transparent against placed-on-paper | the edge baselines derive from the palette on the ACTUAL backdrop |
| brand-001 | the re-crisp step defeated the refine; the 0.9 threshold margin was uncalibrated | the refine strength must survive the downscale; calibrate the thresholds by measurement |
| portrait-001 (fix phase) | the Laplacian metric's horizontal neighbors read scrambled bytes (alpha/G mixed into the luminance) — the recorded FAIL was manufactured, not measured | a metric must be validated against a known-good artifact (the engine's own strength-0 render) before its verdict is believed |
| portrait-001 (fix phase) | the skin-smooth criterion used the raw base as its baseline — the 1.35× upscale's own resampling passes it vacuously | the baseline = the same pipeline WITHOUT the tested adjustment; the criterion must isolate the contribution |

## The pattern

18 card-production lessons vs 0 open software defects. The production
lessons cluster into three skills: **probe-frame discipline** (doc space,
inside regions, raw baselines), **RGBA compositing awareness** (the
transparent pixels, the semi-transparent edges), and **criterion
calibration** (the thresholds measured, not guessed). S1's post-mortem
adds the sharpest instance of the third discipline: a criterion and its
metric must both be validated against a known-good artifact (here, the
engine's own strength-0 render) before their verdict is believed — the
recorded FAIL survived three production firings unchallenged.
