# Face paint methodology: how this face gets painted

[English](face-paint-method.md) | [中文](face-paint-method.zh-CN.md)

**Status: methodology writeup (2026-11-18).** This doc answers one question:
given a reference ID photo, how does compo's pipeline **paint** that face.
Two threads: **the read** (vision models + software parameters — what each
instrument can and cannot do) and **the ops** (the step order from parameters
to pixels). It ends with the honest score and the next step (the PS-master
layered workflow).

The op-level manual lives at
[manual/capabilities/face-paint](manual/en/capabilities/face-paint.md); the
line's charter and verdict history is [genesis](genesis.md).

## 1. The read: how we "see" the photo

Replication requires **measuring better than seeing**. The instruments, with
their measured capabilities:

| Instrument | What | Measured verdict (the lesson) |
|---|---|---|
| **Silhouette walk** (software parameters) | walks outward per row from the face centre: skin test + gap bridging + luminance gating (matte ∧ photo-dark) → the per-row half-width tables `outline`, the curtain tables `hairHalf`, the per-column hairline `hairlineCols` | **The ground truth for geometry.** A naive longest-run scan gets cut by brows/eyes/lashes (anchors collapse into a pinched face); the matte alone leaks over white; the walk's ±1-2px noise must be regularized |
| **Median regularization** | 3-point median × 2 passes, endpoints pinned | the MEAN flattened the jaw's steep taper ~3px (the owner's red line sat exactly in that gap); the median kills single-row noise spikes and preserves monotone tapers and bump peaks |
| **Monotone spline evaluation** | the tables evaluate through a Steffen monotone cubic Hermite | **a proven evaluation defect, fixed 2026-11-18**: Catmull–Rom tangents overshoot at uneven anchor spacing + the near-vertical chin closure — 17 sampled rows bulged OUTWARD inside a strictly descending taper (fixed, with a regression test). **But this is not the whole wave**: the measured table's plateau at t≈0.79 (the soft jaw edge lets the walk read hair-shadow wide, then the skin test finally fails — plateau, then a −0.149 drop: corner-plateau-corner images as a wave) remains, and needs soft-edge compensation (the ledger's next-round mask capability); the patch-class seams (ear-slab rectangles, faceDetail box edges) also read as waves — exactly what the layered line-art-first workflow exists to kill |
| **u2net matte** (88MB CPU) | the subject mask (`models/u2net.onnx`; u2netp 4.6MB fallback) | answers "where is the subject", emits no pixels; the soft-focus edge smears past the visible subject — the mask edge needs the luminance gate; per-side crown/bust asymmetry splits between it and the walks |
| **YuNet landmarks** (libfacedetection, native CLI) | five points + face box + score | one call ended three rounds of eye-distance oscillation; a pure-TS geometric fallback serves without it. **Where the eyes/mouth go is answered by this, not by eyeballing** |
| **face-parse BiSeNet 19-class** (optional 50MB, CPU ~120ms) | the semantic mask: skin / per-side ears / brows / eyes / nose / lips / hair / neck / cloth | measured (2026-11-18): the **per-side ear bands are exact**; the skin class is a solid core 2-4px narrower than the visible soft-focus skin (the mask outline painted hair onto the photo's visible jaw, ΔE +1.3) — the mask does not drive the shipped outline yet; the walks + regularize stay the measurement |
| **Grid compare** (10×12 ΔE + edge energy) | per-cell mean colour distance + worst-cell ranking + the heat map | **the SEE capability itself.** Two rounds of fixing the ear from eyeballing alone mis-located the defect (two owner corrections); the grid tells us WHERE, the pixels tell us WHY. One shared kernel: the CLI script / MCP / editor panel ⑦ |
| **Vision model (AI looking)** | asking a multimodal model to describe/compare crops | **not a keypoint instrument**: on the same crop the vision model read the pupil distance 30px, the calibrated classifier 51px (51 is right). Its correct use is semantic ("where does the ear separate from the face" — the owner's red line IS the spec), never coordinates |
| **Owner annotations** | red boxes = defect location, red lines = ground-truth boundaries | multiple verdicts: when the overlay referee and the owner disagree, **the owner's line is the spec** |

The read's discipline: **measure first, eyeball last**. Every geometry
parameter (brow 28.3% / eyes 39.8% / nose base 65.9% / mouth 75.4% of face
height) has an instrument provenance; vision models and eyeballs give semantic
direction only, coordinates always go back to an instrument.

## 2. The ops: parameters to pixels (the step order)

Every step's product is **data** (parameter tables, stroke records, conv
records), not pixels — any step is replayable, diffable, and editable in
isolation:

1. **Crop the head box** — the photo layer cropped to the canvas aspect
   (`scaleFit` moves the fit, it does not re-frame).
2. **`faceFit` ① the dense read** — matte + low-pass field + palette
   percentiles (skin/hair/paper) + the two-stage damped light fit + YuNet
   geometry + the **measured silhouette tables** (v15-v21: `outlineL/R`,
   `hairHalfL/R`, `hairlineCols`, `earBands`, `browShape`) → stored on the
   layer's `faceFit`. **Zero photo pixels in the output.**
3. **`faceRender` ② the base** — the analytic pipeline × the fitted
   parameters: skull sphere + face-mass height field, normals by central
   differences, Lambert + ambient; the porcelain-skin warm ramp (shadow
   adjusts I only, never the hue) + the features (eyes/brows/nose/lips on
   their measured boxes) + the ear's cross-section line art + the measured
   curtain. **This already contains the master workflow's "value-block
   layer" — but painted into ONE raster.**
4. **`faceDetail` ④ local repaint** — re-render the frame at 3× and
   box-average the named regions (eyes/ears/mouth/nose) back — sub-pixel
   smoothing exactly at the features, everything outside untouched.
5. **`planStrokes` ③ stroke planning** — strands (field-sampled colours,
   silhouette-clamped) / lock clumps / flyaways / brow hairs / lash clusters
   / iris / lip gloss → all **stroke records** (strokes-as-data); same seed
   = same plan, materialized by the native v2 engine.
6. **`softenBoundary` ⑤ the soft-focus pass** — small blur records walk the
   measured edges (face outline / curtains / hairline sweep), materialized
   through the shared convolution kernels; the records persist on the layer's
   `conv`. **The finishing pass is data too.**
7. **The loop** — grid compare (photo vs render, 10×12 ΔE) → worst cells →
   pixel forensics → correct → re-run. Gate: mean ΔE ≤ 15 (11.6 this round).

The order in one line: **read → parameters → base → local repaint → strokes
→ soften → grid compare → correct**. Note what it lacks that sits at the
front of the master workflow — see below.

## 3. The honest score (owner, 2026-11-18)

- **As a replication (compared against the photo): 50/100.** It reads as "a
  human face"; eyes/brows/mouth ~60, ears 5 (last round) — re-scoring after
  this round's ear line art + monotone spline fixes.
- **As painting without a reference: high marks** — the composition, the
  feature placement, the curtain, the tones all hold up.
- **~40 points short of real-skin texture**: soft-focus interior texture,
  pore clustering, subsurface scattering (ears transmit red / shadows drift
  cool / wet-zone highlights), the hair's anisotropic glint — the
  "implicit taste" layer: encodable as rules, not yet encoded.

## 4. Next: the PS-master layered workflow (owner's proposal, 2026-11-18)

The owner's breakdown of how a real PS master paints a replication: **the
photo as the base draft → a new transparent layer, LINE ART first — outline
the correct geometry to completion (face / hair / features / accessories)
with strokes only → only then new layers for colour and rendering, a
different layer per region, each toggleable for isolated comparison and
adjustment → every layer composes into the finished replication.** The key
verdict: **skipping the line art to work on the later stages makes
everything much harder.**

On compo this maps natively — layers are already our native structure; what
is missing is splitting the face pipeline **into the layer tree**:

- **L1 the line-art layer (first — the direct execution of the verdict)**:
  a `faceOutline` op — the measured tables + landmarks rendered as
  **pen-tool-grade Bézier line art** (anchors + handles, C1 smooth — the C5
  impasto verdict already on file) onto its own layer, composited over the
  photo at 55% for direct A/B. The geometry gate (line-art overlap =
  probeable anchor deltas + the grid compare) **precedes all painting**.
  The 2026-11-18 wave is this roadmap's argument: the spline overshoot
  (an evaluation defect) is fixed, but the jaw plateau (a measurement
  defect — the soft-edge walk artifact) and the patch seams (a rendering
  defect — box edges on a single raster) remain — **three defect classes
  that only a standalone line-art layer can localize layer by layer**:
  the line art over the photo exposes the plateau to the eye in round
  one, instead of guessing it from the waves after painting.
- **L2 the region layers**: `faceRender` writes per-region rasters (face
  base / value blocks / features / hair / ears); layer opacity is the
  adjustment strength — the panel toggles layers, compares in isolation,
  and painting iterations stop being global.
- **L3 the texture layers**: pore clusters / subsurface scattering /
  anisotropic hair glint stack per layer, each still replayable data
  (stroke/conv/gradient records) — the 40-point gap is paid down in L3,
  layer by layer.

The order IS the verdict: **L1 must pass before L2, L2 before L3** — each
layer has its own gate (line-art anchor deltas, per-layer ΔE), separating
"drawn correctly" from "painted well" the way the master does.
