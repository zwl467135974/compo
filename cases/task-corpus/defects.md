# The defect ledger — the production-run aggregation (2026-11-07)

Every failure across the unattended run, attributed. Software defects are
the engine/product fixes owed; skill defects are the training items.

## Software defects (the engine/product fixes owed)

### S1. denoise-nlm (8-bit application) is a near-no-op at any setting
- **Found by**: portrait-001 (FAIL 3/7 — the two skin-smoothing criteria)
- **Symptom**: the denoise-nlm adjustment layer moves the composited
  output by mean 1.06/255 between strength 0 and strength 100
  (preserveDetails 0), and the cheek-region Laplacian drops only ~7% where
  the reference semantics smooth heavily. The skin-smoothing use case
  cannot be served.
- **Evidence**: `scratch/ps-forensics/nlm-0.png` vs `nlm-100-pd0.png` (the
  same document, only the strength differs); the portrait-001 accept run
  (the cheek Laplacian 39.3 → 36.6 at strength 55, 36.6 at 100).
- **Suspect region**: the 8-bit apply path's denoise-nlm arm
  (adjustments.rs:2080 — the deep/16-bit path was verified separately in
  the depth rounds).
- **Reproduce**: cases/task-corpus/portrait-001 (ops.json strength 0 vs
  100).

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

## The pattern

16 card-production lessons vs 1 open software defect. The production
lessons cluster into three skills: **probe-frame discipline** (doc space,
inside regions, raw baselines), **RGBA compositing awareness** (the
transparent pixels, the semi-transparent edges), and **criterion
calibration** (the thresholds measured, not guessed).
