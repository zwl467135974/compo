# Release notes

## v0.8.1 (2026-12-10) — Editor fixes: Camera Raw adjustment layers editable, deleting a group takes its layers, strokes recompute only where they land

9 commits since v0.8.0, all fixes: no new format fields — documents are still v30.

**Camera Raw**
- **Camera Raw adjustment layers can be edited.** Double-click a Camera Raw
  adjustment layer's thumbnail, or make one with the add-adjustment menu, and
  the panel that opens reads and writes that layer: its title is the layer's
  name, the sliders carry the layer's own values, and the mixer, parametric
  curve, calibration and grading tables are written back as they were. It
  used to open the Camera Raw filter's own stack of layers (all at zero), and
  the layer that was opened did not change by one field. Filter › Camera Raw
  调整… is unchanged.
- The manual's Camera Raw page is rewritten. It said the values "bake into
  pixels" and that the panel "is destructive", which is not what the code
  does: the Filter menu's panel is a live stack of adjustment layers.

**Layers and the editor**
- **Delete and Shift+Delete are separate.** Delete alone clears the pixels
  inside the selection (and says why when there is none); Shift+Delete deletes
  the layer; the active layer is then the row below the deleted one.
- **Deleting a non-empty group takes its layers too** (like Photoshop's Delete
  Group and Contents). It used to remove only the folder's row and leave the
  layers inside as orphans — still listed in the panel, rendered nowhere, and
  the saved file failed validation. Ungroup first to keep them.
- **Solid layers move**: drag, arrow keys, Alt-drag a copy.
- **Duplicating a layer carries its unsaved strokes**; a mask made in this
  session gets a file of its own.
- **The transform options bar** (X / Y / W / H / angle, ✓ / ✗) appears: shown
  during Ctrl+T, digit keys no longer change opacity while it is open, and a
  value typed into the bar is one undo step.
- **A shape's stroke no longer grows the layer by a stroke width every time it
  is committed.**
- **The built-in brush presets reach the dialog** (5 groups, 39 presets): tip
  angle and roundness, blend mode, smoothing, scatter and dual brush follow
  the preset.
- **The layer list scrolls while you drag**: about 960 px/s at the edge, faster
  the closer you get.
- The Liquify and Select and Mask dialogs are no longer squeezed by the
  generic 480 px cap (900 px wide). Two notices lose their "v2".

**Performance**
- **The selection mapping is built once**: on a 2000×1500 document with 30
  layers each stroke goes from 169.5 ms to 4.1 ms (about 41×); a blur / smudge
  drag recomposites once per pointer event.
- **With vignette, grain and the like in the stack, a stroke recomputes only
  the rectangle it touched**: the compositor's rectangle repaint goes from
  497.1 ms to 9.9 ms; in a document with per-pixel adjustments, a stroke on a
  layer placed at an offset or scaled shows as it is drawn (it used not to at
  zooms of 100% and below). Halftone, add noise, Camera Raw and the other
  neighbourhood-reading adjustments still recompute the whole image.

**Gates at release**: 879 tests (0 failed); Rust 5 parity gates all green
(`ops`, `refine-mask` 22/0, `hygiene` 20/0, `field-strokes` 121/0, `validate`
112/0); `cargo test` 130 + 190 passing.

**Packaging**: refreshed `gui/` bundle and `compo-rs` sidecar — the fixes above
are in the installer. The installer carries u2netp, face-parse-r18 and
onnxruntime; u2net and birefnet_lite remain separate release assets (unchanged
since v0.5.0), on the latest release page only. Binaries are unsigned.

**Known gaps**: tablet pressure, tilt and the eraser end, high-DPI screens and
touch are covered only by synthetic events, never verified on real hardware;
the MSI silent install is untested; mixer-brush strokes carry no smoothing or
symmetry; under halftone, add noise, Camera Raw and the other
neighbourhood-reading adjustments a stroke still recomposites the whole image;
the PSD oracle still misses the chisel bevel family and some CMYK, Lab and
32-bit adjustments; deleting a layer that is another layer's live mask source
leaves a reference the validator refuses; Ctrl+G groups the active layer only;
in the painted portrait the hair and the cloth show stair-stepped glaze bands
at native size. The small items are recorded in ROADMAP.

## v0.8.0 (2026-12-09) — Settings hub & one-click MCP, pen pressure & posture, streaming PSD export, PSD precision parity

28 commits since v0.7.0. Highlights:

**Desktop settings hub, one-click MCP and the review loop**
- **Settings hub** (Settings › Preferences / Settings…): the General page
  remembers the last new-document size and the brush settings; the `AI / MCP`
  page connects compo to Codex, Claude Desktop or Cursor in one click
  (connect / disconnect — disconnecting no longer leaves an empty config file
  behind), and the shared agent folder can be changed.
- **`replayRevision` op (both engines)**: replays the strokes the owner painted
  in a revision onto the layer in one call; the "Submit correction…" dialog
  refreshes live while undo / redo runs in the background, and notifications
  carry a structured hand-stroke summary.

**Brush: pen pressure, pen posture, a smoother feel (format v29–v30)**
- **Pressure follows only the pen**: pressure opacity, per-channel controls and
  brush posture reach the engine and the stroke record; tilt, angle and
  roundness reach the engine (a tilted pen stamps a flattened tip), and
  replaying the record reproduces the painted pixels byte for byte.
- **Pressure size is one setting**; **the pen's eraser end** switches to the
  eraser and back; **fade for opacity and flow**; a press without a drag still
  leaves a dot.
- **Canvas grain (format v30)**: a seamless procedural pattern modulates each
  stroke's ink — unlike the per-dab brush texture; on masks it shows as
  luminance.
- **Soft selections travel in stroke records as zlib (format v29)**: large,
  soft selections that used to exceed the 256 KB record budget and fall back
  to the old density brush now go through the paint engine, and replaying the
  record reproduces the painted pixels.
- Stroke commit and stroke end recompute only the dirty rectangle; the Gaussian
  shoulder of large soft tips uses SIMD; the first pen-down after the pen is
  seen no longer shifts the canvas; an unlinked mask can be free-transformed
  on its own (Ctrl+T).

**Editor interaction**
- Clip-stack rules in the op channel and the Layers panel: deleting a base,
  dropping a layer and choosing the clip target all keep the clipping
  relations under one set of rules.
- Rotate outside the box with an angle readout; Alt+Arrow nudges a copy; digit
  keys set opacity; Curves per channel.
- Anti-aliased shapes; inside strokes for the rectangle family; align to edges.

**Two engines**
- Rust mirror closed: solid layers (`kind: "solid"`) and `toneBands`, the
  validator's fine-grained fields, and the full painted-portrait op set
  (`faceParse` / `portraitTone` / `portraitGlaze` / `portraitDetail`) — a
  13-step painted portrait matches TS pixel for pixel on 53/53 images, in
  38.9 s against 70.9 s.
- **Streaming low-memory PSD export (TS + Rust)**: a 2000×1500, 8-layer
  document exporting a 64.77 MB PSD — the TS ArrayBuffer growth drops from
  +230.2 MB to 0 and peak RSS from 1028.9 to 632.1 MB; Rust peak memory drops
  3.0× and takes 12% less time.
- **PSD import and render precision** (258-file Photoshop oracle): relative
  Selective Color, Hue / Saturation (with Colorize) in 32-bit documents, and
  gamma-1.45 text blending under non-normal blend modes and partial opacity;
  PSD Blend If (blending ranges) is now imported. TS engine 221 → 228
  passing, Rust native 209 → 214, with no regressions.
- Gates at release: 849 tests (0 failed), Rust 5 parity gates all green
  (`ops`, `refine-mask` 22/0, `hygiene` 20/0, `field-strokes` 121/0,
  `validate` 112/0), `cargo test` 130 + 189 passing.

**Format**: v29 (soft selections in stroke records encoded with zlib,
`enc: "zlib"`) and v30 (canvas grain `grain` on stroke records). Documents
carrying either record need 0.8.0 to open; older versions reject them.

**Packaging**: rebuilt `gui/` bundle (with the new paint wasm) and updated
`compo-rs` sidecar. The installer carries u2netp, face-parse-r18 and
onnxruntime; u2net and birefnet_lite remain separate release assets (unchanged
since v0.5.0). Binaries are unsigned.

**Known gaps**: tablet pressure, tilt and the eraser end (Wacom / XP-Pen),
high-DPI screens and touch are covered only by synthetic events, never
verified on real hardware; the MSI silent install is untested; mixer-brush
strokes carry no smoothing or symmetry; in documents with vignette, blur and
10 other adjustment types each stroke tile still recomposites the whole image;
the PSD oracle still misses the chisel bevel family and some CMYK, Lab and
32-bit adjustments; a few known small issues (layer deletion, moving solid
layers, pen-path stroke padding) are recorded in ROADMAP.

## v0.7.0 (2026-12-02) — unified paint engine, 8–40× wasm speedup, painted-portrait glaze & eye detail

35 commits since v0.6.0. Highlights:

**Unified paint engine & 8–40× faster live brushwork (format v27–v28)**
- **One brush engine for hand painting**: the Rust/wasm paint engine is now
  the default and sole interactive brush path in the editor. The legacy
  WebGPU density brush (`gpu-stroke.ts`) and the editor's "v2 paint
  engine" toggle have been removed; the brush options bar wraps cleanly
  with zero horizontal overflow at 1280 px and narrower viewports.
- **Stroke context as data (format v27)**: active selections (`delta1`
  encoded plane) and `lockAlpha` now flow through both the live wasm
  renderer and persisted stroke records, so strokes painted under a
  selection or alpha lock replay bit-identically across native and wasm.
- **Masks as a first-class paint-engine target (format v28)**: brush and
  eraser strokes on layer masks paint opaque greyscale through the paint
  engine, record `target: "mask"`, and live alongside pixel strokes in
  `layer.strokes`, revisions and crash journals.
- **8–40× wasm live-compositing speedup + leak fix**: eliminated full-canvas
  clones and copy-backs on every pointer move (dirty-rect copy-back only),
  fixed `LiveStroke` wasm linear-memory leaks, and enabled wasm SIMD128
  (`.cargo/config.toml`). On a 4000×3000 canvas, interactive frame time
  dropped from ~15.4 ms to 0.38–1.93 ms (500–2600+ fps).

**Every hand tool recorded & clearer owner reviews**
- All hand tools now produce typed session records (`engine`, `density`,
  `conv`, `stamp`) tied to undo/redo history; dodge, burn and sponge now
  drag smoothly in one undo step.
- Revision overlays draw only the owner's hand strokes over the dimmed
  photo (erases in red, mask strokes in cyan), and `compo revisions` /
  `compo_revisions` lists unread revisions first with structured hand
  summaries.

**Painted portrait — glaze, eye detail & editor entry**
- **Portrait glaze & eye detail**: `portraitGlaze` brings skin/hair/cloth
  tone fidelity close to the photo (fixing border seams and haloes), and
  `portraitDetail` adds pixel-measured, designed eye details (lashes,
  liner, iris rings and highlights) on top. The portrait batch now bakes
  through the paint engine (`bake: "native"`) on both CLI/MCP and the
  editor.
- **Editor entry**: `Layer › Painted Portrait…` runs the same shared
  dual-target planner (`portrait-plan.ts` / `portrait-run.ts`) in one undo
  step using the bundled wasm face-parse model and paint engine.

**Two engines — TS first, Rust mirror closed on 3.12–3.16**
- Settled engine workflow: new capabilities land in TS first (agent op +
  editor UI), followed by the Rust mirror under the parity gates.
- Rust `compo-rs apply` and Rust MCP now replay `setStrokes` /
  `addStrokes` (both pixel and mask records) onto PNGs byte-for-byte with
  TS, enforce the full lock/provenance/unread-revision `guard()`, and
  validate `revisions[]`, `marks[]`, v27 context and v28 mask records.
- Gates at release: 705 tests (0 failed), Rust 5 parity gates all green
  (`ops`, `refine-mask` 22/0, `hygiene` 20/0, `field-strokes` 121/0,
  `validate` 75/0), `cargo test` 123 + 172 passing.

**Format**: v27 (stroke context: `lockAlpha` + `delta1` selection plane)
and v28 (mask stroke records `target: "mask"` in `layer.strokes` and
revisions).

**Packaging**: rebuilt `gui/` bundle with the SIMD128 ABI-2 paint wasm
and updated `compo-rs` sidecar. The installer carries u2netp,
face-parse-r18 and onnxruntime; u2net and birefnet_lite remain separate
release assets (unchanged since v0.5.0). Binaries are unsigned.

**Known gaps**: portrait lip/brow/hairline detail stages and 2× HD card
are next in the face line; the 5 portrait ops and `kind: "solid"` layers
are not yet mirrored in Rust; mixer/grain strokes on masks and selections
whose `delta1` plane exceeds 256 KB fall back to the legacy density
brush; Wacom / XP-Pen hardware matrix columns remain to be verified on
physical tablets.

## v0.6.0 (2026-11-28) — the paint engine, the face line, an agent that sees and is corrected

322 commits since v0.5.0. Highlights:

**The paint engine (Rust, two targets: the native binary and a wasm shell
inside the editor)**
- An engine ported from Compositor: the brush model tree, 38 built-in
  presets and a preset picker, dynamics, coverage and stroke synthesis,
  symmetry and outline axes, mip / pattern caches, the retouch tools, the
  mixer. The v2 brush works in the editor (settings dialog, stabilizers,
  tablet pressure).
- **Strokes as data** (format v13): `strokePath` v2, `setStrokes` /
  `addStrokes` / `exportStrokes` — stroke records live in the project and
  replay bit for bit. The native engine no longer clones the whole layer
  surface for every stroke: a 51,000-stroke bake went from 118.6 s to
  7.4 s, the file unchanged.
- Power stroke, .abr brush import (legacy v1 / v2), v2 stroke translate,
  the PSD write round trip, timelapse and the crash journal.

**The face line (the painted portrait)**
- Face fit, face read, the stroke planner; **face parsing** (19 semantic
  classes; the model ships in the installer, 53 MB); measured silhouette
  tables (v15), convolution as data (v16), per-side hair / ear / brow
  tables (v18, v19, v21), the line art tracing the photo's ear (v23).
- **The painted portrait by one command**: `portraitTone` /
  `portraitFeatures` / `portraitInk` — the tone curve of the skin, the
  hair and the cloth, the features, and a line art aligned with the photo.
- The face painting panel in the editor.

**An agent that sees, is corrected, and does not step on your work** (the
iteration list of 2026-11-24)
- `compo_render` views: a rect, a scale, a layer subset, a mask / alpha
  channel, and the linked comparison with a reference; histograms and
  measurement.
- The `refineMask` op (the Select-and-Mask chain: expand, smooth, shift
  edge, contrast, feather, guided feather, snap); `compo_face_grid`.
- **Locks and provenance**: every op passes one guard — a locked layer, an
  owner's layer never rewritten whole; `madeBy` / `touchedBy`.
- **Two hands in one project**: the external-modification dialog merges per
  layer, an agent's batch retries on a compare, and the revision protocol
  (`compo_revisions`).
- Apply receipts, dry run and preview.
- **Tone bands** and **solid-colour layers** (v25); **strokes from a
  direction field** (`fieldStrokes`: a plan measured on the picture's own
  flow, one seed one plan).
- **Recipes, snapshots, project hygiene**, and a raster transform's recipe
  re-run in place (v26).

**The two engines**
- The Rust engine's mirrors filled in: `refineMask`, the `fieldStrokes`
  planner (with V8's trigonometric functions ported), provenance and
  recipes, copy-on-write, the validator brought to v26. Five parity gates:
  ops, refineMask 22, hygiene 16, fieldStrokes 121, validate 54.
- A real bug fixed: comparing file states by stamp across the two hands, a
  file whose time lay in the second half of a millisecond read as changed
  (about one in two), and a snapshot kept no copy of it.

**Genesis (something from nothing)**: the web-asset pipeline, the
procedural asset ops, the v12 document timeline, layout affordances and
the colour system, the Loomis face-construction template; three pilots.

**The task corpus**: directions #3 to #15 — ecommerce ad creatives,
photographer raw batch, creator covers, app-store screenshots, wedding
studio, product retouch, ops visuals, ID photos, tech docs, archviz post,
editorial image, print design, portrait high-end — each past its human gate.

**Format**: v13 to v26 (strokes as data, the document timeline, silhouette
tables, convolution, per-side tables, face parsing, solid layers, a
recipe's input).

**Packaging**: the installer carries u2netp, the face-parse model and
onnxruntime; u2net / birefnet_lite stay separate release assets (unchanged
since v0.5.0) and go into the install folder's `models/`. The installer was
installed, run and uninstalled once. The binaries are unsigned.

**Known gaps**: the painted-portrait command's entry in the editor and the
likeness gap the cold judges name (the face line's next step);
`frequencySeparate` / `softenBoundary` recipes do not re-run in place; the
Rust validator promises no false refusals only — the TS validator is the
authority; the planner's Rust mirror is pinned to the trig of Node 24's V8.

## v0.5.0 (2026-11-11) — the capability sweep: puppet warp, the style panel, the gallery bokeh, the refine workspace

151 commits since v0.4.3 across the engine, the desktop editor, the agent
surface and the task-corpus flywheel. Highlights:

**Engine — Photoshop-parity depth**
- **Puppet Warp** (ARAP mesh deformation): op + editor pin tool + a
  TS↔Rust parity gate — meshes, solves and renders bit-identical across
  engines; the mesh divergence's real root cause (a negative-bound wrap
  marking the pad ring covered) found and fixed by the gate itself.
- **Layer styles complete**: the full style panel (per-family surfaces,
  preset save/apply), the .asl round-trip (`exportStyles` — the export
  loads in Photoshop 23's Styles panel; three serialization defects fixed
  against that oracle), and 9 of PS's 10 layer effects render.
- **The Blur gallery**: field / iris / tilt-shift on one variable-radius
  sampler, plus the **bokeh highlight pass** (peak-channel selection,
  full-blur spread, local-fraction landing).
- **The blend-mode set complete**: 27 of 27, plus **blend-if**
  (this-layer/under-channel gates) and the **wave** filter (seeded,
  dual-engine identical).
- **Retouch**: brush dynamics (seeded size/opacity jitter), luminosity
  masks, Calculations / Apply-Image, spot channels with composite
  overprint, the ML **subject matte as a session** (threshold / feather /
  add / subtract), **definePattern**, content-aware fill/scale/move.
- **Deep color**: 16-bit decode rebuilt (bulk assembly) with **row-ranged
  region decoding** — a sparse deep probe decodes only the region's rows,
  verified bit-equal to the full decode; deep GIF export.

**Desktop editor**
- **选择并遮住 (refine workspace)**: smooth / shift-edge / contrast /
  feather over any selection with a live red-overlay preview, applied
  back or baked as a layer mask.
- Text deep water (paragraph boxes, vertical, path text, faux styles,
  PSD live text records), align/distribute, line styles, crop ratios,
  RGB split, channel-pack export, PDF import (a layer per page), GIF
  layers with a timeline, five lens-effects optics, the history panel.
- Fixed: the browser dev boot (a cold-boot ordering crash), **psb import
  broken in the browser** (a `process` reference in bundled code), the
  psd/spa import defects the UI suite caught.

**Agent surface**
- New ops: `puppetWarp`, `wave`, `setMask { subject/session }`,
  `setMask { colorRange }`, `definePattern`, `exportStyles`,
  `calculations` / `applyImage`, blend-if fields, `strokePath` dynamics,
  `setLayerAnimation` (GIF timelines) — all dual-target and
  parity-pinned.
- The **UI task suite grew to 27 industry task chains** (retouch / art /
  design) driven through the real interface — **27/27 USABLE**.

**Task corpus (the flywheel)**: 10 task cards produced and run across 5
professions (ecom, portrait, archviz, print, game UI, brand) — 9/10 +
10/10 verdicts, 16 production lessons clustered into 3 skill
disciplines, defects.md carrying the honest S1 defect (denoise-nlm 8-bit
near-no-op).

Packaging unchanged (the gitee-friendly split): the installer carries
u2netp + onnxruntime; u2net / birefnet_lite download separately into
models/ from the release assets.

## v0.4.3 (2026-11-04) — the stroke-emboss shading fix

Two real PSD-import fixes plus the oracle bookkeeping set straight:

- **The interior paint order fixed** — a layer's inside stroke painted
  after the bevel planes, so a Stroke Emboss's shading was erased by its
  own stroke band (every stroke-emboss PSD read the band as a flat
  fill). Photoshop's measured order is interior effects → inside stroke
  → bevel last; the composite now matches (`bevel-stroke-emboss-inside`
  residual 8.91 → 0.45, styled combos 3.16 → 1.20). **Center strokes
  split too**: the inner half paints over the layer, the outer half
  slides beneath it (7.89 → 4.40).
- **A curved-edge correctness fix** in the sharp-edge coverage gradient
  (the Sobel gy kernel read a wrong tap twice — a no-op on
  axis-aligned edges, which is why the corpus barely moved, and a real
  tilt on curved ones).
- **The oracle bookkeeping corrected**: the "222/258" carried since the
  Lab campaign never reproduced on the pushed tree — the true baseline
  was 219; with this release's fixes the corpus stands at **221/258**.
  (Also fixed the oracle gate's own 16-bit Lab quantization, which had
  collapsed the lab16 gradient-map measurement to a constant.)

Packaging unchanged (the gitee-friendly split): the installer carries
u2netp + onnxruntime; u2net / birefnet_lite download separately into
models/ from the release assets.

## v0.4.2 (2026-11-04) — the R7 first cuts

PSD-import fidelity round, everything measured against the 258-file
Photoshop oracle corpus:

- **Lab documents' adjustment semantics landed** — Levels/Curves as
  per-channel Lab records on the stored L/a/b, Brightness/Contrast on L
  only, gradient map driven by stored L over Lab stops (floor rounding on
  the document grids), colorize and photo filter corpus-fitted: the Lab
  category went **8/24 → 22/24**.
- **32-bit RGB documents stage deep** (16-bit PNG) when their adjustment
  is one of the float-kernel kinds, and those ops run as float kernels
  (hue-saturation unclipped, colorize ×(1−|L|)): rgb32 **9/14 → 11/14**.
  The corpus stands at **222/258** (was 206 at the v0.4.0 line).
- **The bevel contour keys fixed** — the Contour element (MpgS) and the
  Gloss Contour (TrnS) were read in the wrong priority, so every
  contour-carrying bevel imported the identity gloss line as its height
  profile; contour-carrying bevels now shade through their real profile
  (per-file means collapsed: ramp-peak 19.4 → 2.0, gloss-double-ring
  29.8 → 2.2).
- Packaging unchanged (the gitee-friendly split): the installer carries
  u2netp + onnxruntime; u2net / birefnet_lite download separately into
  models/ from the release assets.

## v0.4.1 (2026-11-01) — the installer carries the models (built, never published)

> **Status (corrected 2026-11-04):** v0.4.1 was **never published** —
> its all-models-in-bundle MSI (182 MB) cannot pass gitee's 100 MB/file
> attachment cap. The direction was superseded by the gitee-friendly
> split that the published v0.4.0 (2026-11-03) ships instead: the
> installer carries u2netp + onnxruntime, and u2net / birefnet_lite
> download separately into models/. The hard floor is unchanged: the
> CPU-only baseline always works, and the instant u2netp tier is in the
> bundle with zero runtime downloads.

v0.4.0's installer (12 MB) shipped **without the model tiers** — an
installed machine could not run the ML matte the release advertised,
which broke the standing hard floor ("heavy assets ship inside the
installer, no runtime downloads"). Fixed for real:

- **models/ ships in the bundle resources** — u2netp (4.6 MB), u2net
  (88 MB) and birefnet_lite (114 MB) all ride inside the installer
  (~190 MB now); nothing downloads at runtime, ever.
- **The desktop can reach every tier** — a `ml_model_path` shell command
  resolves an installed tier through the asset protocol; the editor's
  options bar gains a **主体模型** dropdown (u2netp instant default /
  u2net / birefnet_lite, with a progress toast on the slow tiers);
  per-tier sessions are cached. Agent surfaces point `COMPO_MODELS` at
  the install dir (models sit in `models\` next to compo-gui.exe).
- The u2netp tier is still copied into the app assets for the instant
  default; the heavy tiers ship once (resources) so the installer does
  not carry 200 MB of onnx twice.

## v0.4.0 (built 2026-11-01; published 2026-11-03) — the ecommerce-corpus fix round

> **Published as the gitee v0.4.0 release (2026-11-03, split packaging)
> — a content superset:** this round plus the completed native engine
> rewrite ship under the one tag.

Everything below came out of the first task-corpus direction
(`corpus/ecommerce-listing`, T01–T07, round-3 human gate passed): each
item traces to a defect the agent actually hit while producing
industry-grade deliverables, then got fixed with tests (256 ok / 0 fail).

- **Color-key masking (`setMask keyColor`)** — the magic-wand as an op:
  key a background colour out of a layer's own pixels (`keyColor` +
  `keyTolerance`, Chebyshev distance), `invert` flips keyed-out/revealed;
  the exactly-one-of rule now spans file/source/fill/region/keyColor.
- **Live text layers from ops** — `addLayer` with a `text` spec and no
  imageFile auto-rasterizes the glyphs Node-side (measure-wrapping at
  `boxW`, CJK-capable via system fonts); the live spec stays the source
  of truth and the editor re-rasterizes on edit.
- **RGB JPEG render** — `compo render <dir> -o out.jpg` (alpha flattens
  over white, `-quality` respected) — the commerce deliverable format.
- **`cut-subject --engine rembg`** — the alternative matte source: the
  installed Python rembg generates the alpha for the materials the
  bundled u2net tier cannot solve (white-on-light). The engine pins an
  explicit model id (default `u2net`), refuses to run models that are
  not already on disk (no implicit GB-scale downloads), and converts
  rembg's RGBA cutout to a grayscale matte — validated pixel-identical
  (IoU 1.0) against the reference on the watch material.
- **birefnet_lite tier landed** — `models/birefnet_lite.onnx` (fp16, 114 MB)
  joins u2net/u2netp in the model tier directory; on the hardest corpus
  material (the low-contrast watch) the bundled u2net finds nothing (0.02%
  coverage) while birefnet_lite finds the subject (17.7%) — opt-in via
  `compo cut-subject --model birefnet_lite`.
- **Native-size (linked) mask painting** — `strokePath target:mask` on a
  linked mask now maps the native-size raster through the layer
  transform (canvas-sized masks keep painting doc-space), replacing the
  hard raster-size refusal.

## v0.3.0 (2026-10-30) — the vector stack + ML matte upgrade

Everything below landed since v0.2.0 (2026-10-29), probe-verified and
browser-tested:

- **Vector paths end-to-end (format v10)** — the four Photoshop path
  booleans (合并/减去/相交/排除; the first subpath always combines), the
  路径 panel (存储形状 / 选区转路径 / 描边… / 载入选区 / 删除) with four
  new ops (`addPath` `updatePath` `deletePath` `pathToMask`), selection→
  path tracing (`pathFromImage` — crack-lattice contour tracing with
  Douglas-Peucker + corner detection, tolerance-adjustable), 描边路径
  (`strokePath pathId` — every subpath strokes independently, holes never
  connect), and shape strokes (PS 图层 › 描边: width/colour, inside/
  centre/outside alignment, solid/dashed/dotted, the ink box auto-pads so
  outward strokes never clip).
- **Live vector rendering (V5b)** — past 100% zoom, shape layers
  re-rasterize at screen resolution: vectors stay razor-sharp instead of
  showing the doc-res raster's bilinear smear (edge transition 4-5 device
  px → ~1.5, measured at 337% with sub-pixel panning).
- **ML subject matte upgraded** — u2net full (fp16, 88 MB, ~0.2 s CPU
  inference) is the CLI/MCP default tier, with u2netp kept as the
  fallback and the editor's wasm tier; birefnet_lite is opt-in by
  explicit model id. `compo cut-subject --model <id>` and the MCP
  `model` parameter select tiers; the pipeline is driven by a per-model
  spec table (resolution / normalization / post-normalization).
- **PSD import** — the bevel Contour **Range** semantics cracked (the
  input window on the height; the new `contourRange` field — both public
  references had this open), and gradient/pattern FILL layers import as
  editable shape layers (gradient overlay / pattern overlay effects)
  instead of baked pixels.
- **Editor polish** — dark thin scrollbars everywhere (the v0.2.0 trial
  feedback), README demo GIF rebuilt with per-frame palettes + Floyd-
  Steinberg dithering + k-means quantization.

## v0.2.0 (2026-10-29) — the PS-parity push

Everything below landed since v0.1.0 (2026-10-14), each verified against
Photoshop behaviour and probe-tested:

- **The 2026-10-26..28 campaign**: history panel (every step listed, click
  any step to jump), text re-raster at the transformed resolution
  (scaling type stays crisp), the vector pen with real curves + anchor
  editing + path shape layers + text on a path, paragraph layout,
  align/distribute by ink bounds, line strokes, crop ratios, RGB
  dispersion, Channel Pack, PDF import (each page a layer), GIF layers
  with the frame timeline, Lens Effects (CPU cut), PSD export carrying
  live adjustment layers.
- **New tools**: color replacement brush (tolerance, contiguous/
  discontiguous, hue/saturation/color/luminosity modes — W3C non-separable
  blends), history brush (pick any snapshot in the history panel, aligned
  stamp), path / direct selection (A — marquee anchors, convert smooth↔
  corner, delete segment), and the full liquify panel: dense mesh with
  forward-warp, push-left, twirl CW/CCW, pucker, bloat, reconstruct,
  smooth, freeze/thaw — replayable, same math as the op.
- **Text**: all fifteen Photoshop warp presets (bend + horizontal/vertical
  distortion, format v9), per-run styling inline (style a selection —
  font/colour/size per run survive re-edit and wrap), underline/strikethrough.
- **Lens corrections**: the lensfun database (1253 lenses) — distortion,
  lateral CA and vignetting calibrated per lens/focal; 滤镜 › 镜头校正
  picks the profile, or the `applyLensProfile` op does it headless.
- **Editor completeness**: mask unlink with independent placement (the
  layers-panel mask strip + chain toggle), fill-opacity field, layer locks
  (🔒, advisory to ops), animation-frame reorder, gradient presets for
  both the gradient tool and gradient map (built-in ramps + custom),
  alpha-accurate auto-select picking, scaled export for PDF/CMYK/GIF
  (float-space resample for deep documents).
- **Agent surface**: the same features as ops — `strokePath` now covers the
  whole stamp family (clone with `source`, color-replace, history stamp)
  and can target a layer's mask; `paintGradient` takes multi-stop ramps;
  `liquify` and `applyLensProfile` are first-class ops; every op stays
  atomic (a bad batch changes nothing).
- **PSD import**: now measured against 258 Adobe-authored oracle files —
  222 (86%) match the stored composite within the gate (mean ≤1.0,
  p98 ≤8/255). The stragglers: bevel/contour/satin effects, non-RGB
  adjustment modes, smart-filter masks, styled-text rendering.

Known gaps: no panel docking; layer effects on deep (16-bit/EXR) documents
still quantize through 8 bits (PIZ/PXR/B44 and tiled/multipart EXR are
rejected loudly); PSD import — the four buckets above (36/258 files);
GPU brush acceleration is experimental and off by default; vector shape
editing is foundation-level next to PS's full vector stack; installers
are unsigned, so SmartScreen will warn on first run.

| artifact | platform |
|---|---|
| `compo_0.2.0_x64_en-US.msi` / `.exe` (NSIS) | Windows 10+ x64, no prerequisites |

## v0.1.0 (2026-10-14) — first desktop release

The first build handed to working artists. What's inside:

- **Engine**: layered compositor with 20 adjustment kinds (live, re-editable,
  maskable), Photoshop-consistent blend modes, deep color (16-bit PNG / EXR /
  Radiance HDR documents), ML subject select (bundled u2netp — no downloads),
  content-aware fill, three-mode spot healing, clone/heal stamps, blur/smudge/
  liquify brushes, selections with feather/expand/contract/color-range.
- **Print**: full CMYK pipeline on CPU — soft proof (校样颜色 / 溢色警告)
  with installed ICC profiles, ink probe, CMYK TIFF / Adobe CMYK JPEG /
  print PDF export.
- **UI**: Photoshop muscle memory — five-region layout, menu bar, right-click
  menus, the PS keymap (remappable in 设置 › 快捷键), digit-key opacity,
  marquee constrain/center, Tab/F screen modes, eyedropper/hand/zoom/crop
  tools. Everything runs CPU-only; GPU brush acceleration exists but is
  **off by default** (设置 › 性能, experimental).
- **Agent-native**: the same document folder is scriptable end to end —
  `compo` CLI + MCP server, atomic ops, exact pixel probing.

Known gaps to set expectations: no History panel (Ctrl+Z / Ctrl+Shift+Z
step undo/redo), no panel docking, no crop presets, text/shape layers are
simpler than PS's. Documents are **folders** (`manifest.json` + `images/`) —
save-as picks a new folder.

| artifact | platform |
|---|---|
| `compo_0.1.0_x64_en-US.msi` / `.exe` (NSIS) | Windows 10+ x64, no prerequisites |
