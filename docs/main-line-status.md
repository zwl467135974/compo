# Main-line status — the three ledgers (2026-11-05)

[English](main-line-status.md) | [中文](main-line-status.zh-CN.md)

Written so either machine reads the same picture at a glance. Settled by
the [direction decision](ROADMAP.md) (2026-11-05): **PS is the teacher,
not the target** — the oracle residuals rest documented, the 258-corpus is
a regression gate, and the **task-corpus program (Phase 1) is the main
line**.

## 1. Done (both machines, latest round)

| Item | Where |
|---|---|
| Direction decision landed; the oracle chase rests documented | ROADMAP 2026-11-05 |
| Task-corpus Phase 1 pilot: **ecom-001 白底主图** — card + materials + agent run + probe acceptance, **PASS 6/6** | `cases/task-pilot/ecom-001/` |
| **.atn** parser + event→op mapper + CLI (playback subset; unsupported steps fail loudly) | commit 5721b26 |
| **denoise-nlm** (Reduce Noise): NLM adjustment kind + editor menu + exact parity gates | commit d63b771 |
| Perf batch 2a — **cancel budget** (≤44 ms; measured 26 ms Rust / 63 ms TS), MCP both engines, CLI Ctrl+C | commit 95d6b27 |
| Perf batch 2b — **decode-once caches** (both engines) + **transient scratch pool** | commits 14656e5, 8b0f4d4 |
| Perf batch 2c — **zstd workspaces** (`compo pack/unpack`, byte-exact round trip) | commit 06c7aba |
| **.asl style library** — reader + `setLayerStyle` op, validated on Adobe's shipped Abstract Styles.asl | commit db167ce |
| gitee quota round: repo rebuilt, big materials live outside the repo | commit dab64c2 |
| This machine, same day: the two blocked D1 files **import and render end-to-end** (five reader fixes the corpus never exercises), gradient-stroke layer effects wired (`effects.stroke.gradient`), baselines 消除星星 21.50/p98 91 · 弹窗 2.41/p98 2; the residual **rests documented** per the direction decision | commit b180f5a, `scripts/real-native.ts` |

## 2. Defined, open

- **Task corpus Phase 1 is 1 card deep.** The standing recommendation is
  e-commerce design + portrait retouching; the occupation map ranks
  电商主图 100 / 直通车推广图 80 / 人像影楼 75 / App 截图 75. Standing
  rule: a task card lands **with materials and an acceptance instrument**,
  or it does not land.
- Phase 2 (map-wide rollout) and Phase 3 (standing flywheel) are defined,
  not started.
- **Aesthetic acceptance instruments** (portrait retouching's "natural or
  not") — the named open problem; Phase 1 must settle the proxies.
- Corpus storage layout, licensing labels per material, per-card "done"
  thresholds — scheduled by Phase 0, unanswered.
- **.asl style library: DONE (2026-11-06, the other machine).** The
  reader is implemented and validated against the install's shipped
  **Abstract Styles.asl** (the acceptance instrument, in
  `test/fixtures/asl/`): container + per-record tolerance (a malformed
  pattern record skips by its own length word), effects map through
  ag-psd's `parseEffects` into the corpus-verified `mapEffects`, pattern
  overlays stage the library's own pixels; op `setLayerStyle` +
  `compo asl` list. commit db167ce; gated as `test/asl.test.ts`.
- **.atn round-trip validation: DONE (2026-11-05, this machine).** The
  root cause was ours, not PS's: `readValue` consumed the value's OSType
  and `readValueModern` consumed a SECOND four bytes as its own — a
  4-byte skew on every modern descriptor value. Fixed (the OSType is
  consumed once and passed through). Acceptance: all NINE shipped
  Photoshop preset action sets (`Presets/Actions/*.atn`, Adobe's own
  writer output — machine-local, not redistributable) parse cleanly, plus
  photocraft's seven synthetic fixtures and our built v16 fixture,
  gated as `test/atn.test.ts`.
- Deferred deliberately: the photocraft job model (`wait:false` +
  jobs.list/jobs.cancel — Phase B once a UI needs progress).

## 3. What needs Photoshop (or what we must build)

**A. Things waiting on the Photoshop application:**

| Item | Needs | Machine |
|---|---|---|
| .asl style-library validation | a real PS-authored .asl — **already in hand**: the install's `Presets/Styles/Abstract Styles.asl` | **this machine** |
| .atn round-trip acceptance | **DONE** — the shipped `Presets/Actions/*.atn` are Adobe's writer output; all nine parse | **this machine** |
| Real-file forensics (re-save verdicts, artist probe files — e.g. the 32-bit clamp-semantics probe at several saturations) | PS COM automation | **this machine** (已跑通 消除星星/弹窗/卡牌数字 的重存) |
| The task cards' **real materials library** (authentic RAW / layered PSD deliverables) | tutorial mining + collected materials | either |

**B. Capability gaps to build (the reference survey's list, updated):**
already landed — .atn parsing, denoise-nlm, cancel budgets, zstd packs,
decode-once, and (2026-11-06, commits 2a9daf1+cas+volumetric) the **blur
family** (Field Blur pins / Tilt-Shift / Radial spin+zoom), **Halftone
Pattern**, **Content-Aware Scale** (seam carving as the
`contentAwareScale` op, dual-engine byte-identical bakes), and
**Volumetric Light** (lens-effects' sixth optic — godrays toward the
picture's own light, auto-sourced or pinned). Also stale-row corrections:
**type on a path / area type** were already in the engine —
`TextSpec.path` (doc-space polyline, glyphs on tangents) and
`boxW`/`boxH` paragraph boxes, with layout tests; the ledger row predates
them.
Then the 2026-11-06 capability-gap sweep closed the rest of the
buildable list: the **R7 deep asymmetry** (the four float-direct colour
kernels mirrored to TS, deep parity 16/16), **Content-Aware Move** (the
region pastes at the destination, the hole content-aware fills before
the paste — ops-parity byte-identical), **smart-object originals** (PSD
import no longer drops the embedded source; validated against real
psd-tools fixtures), **DPX** (real Nuke scans from OpenImageIO-images as
the acceptance instrument, FFmpeg-extracted ground truth), and the
**brush family** (pattern stamp — doc-anchored tiling with PS's Aligned;
art-history gate — stamp + tolerance paints only where the current pixel
differs from the source; background eraser — edge-aware erase with
contiguity and Protect Foreground Color; editor tools for the eraser and
the art-history tolerance; dual-engine byte-identical, behavioural tests
in test/brush-family.test.ts). The pattern stamp's editor tool landed the
same day (pattern-stamp.ts — the options bar picks the tile from project
assets, Aligned + mode; the tile grid is the op's, so an editor stroke and
an agent op lay the same grid; PS's 编辑→定义图案 snapshot is a later UI
batch); the background eraser and the art-history tolerance landed with
gap I itself. PS's art-history stylized dab styles remain an interactive
aesthetic, not the headless primitive — the note stands.
The architectural backlog opened with its cheapest, most load-bearing
item: the **per-filter benchmark** (scripts/bench-filters.ts +
docs/benchmarks.md, both languages) — every adjustment kernel and the
operator kernels measured on one deterministic 4 MP fixture, medians
recorded as budgets. The first run already ranked the perf backlog: the
point kinds split into LUT-driven (6–17 ms/4 MP) and float-math colour
kinds (1.5–5.5 s) ~300× apart, denoise-nlm (14 s) and rgb-split (5.5 s)
lead the spatial class, contentAwareScale is super-linear by design
(≈0.7 seams/s). Budget policy: >25% regression on the same machine class
is a perf defect.
Still open — **shelved pending real acceptance instruments** (the .atn
lesson: self-written bytes only prove the writer): **spot channels** and
a richer smart-object PSD (Cylinder warp) (the PS machine produces the
real PS-authored files), **IFF + old-Cineon V2** (checker.cin has no
working decoder anywhere; need a real decodable .cin). The run8 families closed
entirely on 2026-11-06 (five rounds, deep parity 26/26 — every adjustment
kind evaluates float-direct on the deep walk); the wider opt-in GPU
surface stays architectural backlist.

## 3.5 The corpus-method correction + the cross-machine work queue (owner, 2026-11-09)

**The corpus-method correction.** The task-corpus phase-machine flywheel
(2026-11-07's ten-card breadth run) is **retired as a method** — the
owner's call: not rigorous enough. The artifacts stand as evidence (the
scoreboard, the skill notes, the CMYK end-to-end), but the standing
corpus method is the **direction deep-study route** direction #2 opened:
per direction, a deep-study doc (task inventory → spec digest → materials
plan) → cards with declared-spec acceptance instruments → one direction
at a time, to completion. Corpus directions are a **separate track** from
engine implementation — they validate it, they don't drive its queue.

**Why the work queue lives here.** The session-scoped todo lists do not
sync across machines; the repo does. Items decided on one machine must
land in this ledger or the other machine never sees them. The queue
below is the standing cross-machine work list — either machine picks an
item, designs, lands it with the gates, and ticks the row.

## 4. Next on the main line

**Track A — corpus directions** (the separate track, per §3.5): direction
#2 大促/活动页 is in progress on the PS machine's flywheel (T01 2/2 PASS;
T02–T07 queued). New directions open by the occupation-map order, each
with the deep-study doc first.

**Track B — engine capability** (either machine; each item lands with the
gates and a ROADMAP round):

| # | Item | Instrument / spec | Open design question |
|---|---|---|---|
| B1 | **✅ Spot-channel reader** (2026-11-09) | instrument: `materials/spot-channels/` | LANDED — `manifest.spotChannels: [{ name, file }]` (additive), gray PNG assets `images/spot-N.png`, both engines parity-identical; v1 preserves the data, composite painting is the follow-up; names from resource 1006 (Pascal strings) |
| B2 | **✅ Cylinder/custom-warp mesh reader — LANDED (2026-11-09, baked-on-import; TS + Rust sides; the psd parity gate carries the instrument as a case — manifest equal, 2 PNGs 0 delta)** | instrument: `materials/smart-objects-rich/smart-probe-cylinder.psd` | DECODED: the mesh rides the layer's SoLd descriptor (tagged block; data = 'soLD' + ver 4 + VersionedDescriptor 16) — items Idnt/placed TEXT, ..., Trnf VlLs 8 doubles (the placement quad), warp Objc → warpStyle=warpCustom, bounds (classFloatRect), customEnvelopeWarp → meshPoints ObAr (prefix 16 + desc class customEnvelopeWarp) with **Hrzn + Vrtc UnFl[#Pxl] n=16 each** (the 4×4 grid as two planes, row-major, doc px; corners (84,92)(355,48)(383,273)(84,273)). CRITICAL: ag-psd DROPS the layers of warp smart objects entirely (compositor fallback) — the import path for these files rides readPsdPlanes (which parses both records: 背景 full-canvas + warp-source 335×189 with alpha). Design: bake-on-import (mesh-warp the record's pixels into the bounds, transform = bounds, smartSource from lnk2) |
| B3 | **✅ probe render cache + sparse evaluation — LANDED (2026-11-09)** | content-keyed composite (manifest bytes + render-input stamps → sha256): in-process memo for the MCP session, raw RGBA sidecar for CLI one-shots (≥1 MP, 1 GB FIFO); sparse region composite when the stack has no spatial kernels and no deep assets (masked groups refuse — canvas-relative mask stretch) | bench-first held: cold full 72/261 ms (sidecar write included), sparse 14 ms, memo hit ~5 ms, sidecar 16-19 ms — budgets in docs/benchmarks.md; test/probe-cache.test.ts 5/5 (cross-path bit-exactness, revision bumps, refusal rules) |
| B4 | **✅ sparse raster reads — LANDED (2026-11-09); scratch/streaming IO stays backlist** | the demand came from B3's documented gap: deep probes had no region mode. The audit showed the shift needs no walk change (all canvas-relative geometry sits in the refusal set), so the deep branch rides the region-shifted manifest through composeDeep unchanged | deepcompose.ts zero diff (Rust mirror untouched); bench `stress deep`: decodePng16 ≈1.1 s is the recorded deep bottleneck, composeDeep 382 ms, sparse tiers 22.9 ms (warm decode) / 1.17 ms (memo); budgets in docs/benchmarks.md; tests 7/7 |
| B5 | **open — shape-layer synthesis via ops** (ISSUES #11, creator-covers/T01) | `fill` is a setMask-only source and addLayer demands imageFile, so an agent cannot create a shape layer (format.md documents layer-carried `shape` as editor-written rasters); the corpus workaround is generator-drawn PNG assets | open design question: an addLayer `fill`/`shape` raster source (rendered through the mask path's procedural rasterizer), or a `setShape` op |
| B6 | **open — honor text `runs` in the CLI rasterizer** (ISSUES #12, creator-covers/T01) | rasterizeTextPng renders the whole block in spec-level color (format.md's documented degrade), so mixed-style lines — the cover craft's core device — need separate per-segment layers | open design question: per-run glyph segmentation in text-raster.ts (the editor's DOM path already styles runs; the Node side needs the same walk) |
| B7 | **open — vertical text (直排) in the CLI rasterizer** (ISSUES #14, creator-covers/T04) | `direction: "vertical"` renders horizontal and clips; the corpus workaround is a per-glyph layer stack (upright glyphs, top-to-bottom — the 直排 look, but N layers where one should do) | open design question: column layout in text-raster.ts (shared with the editor's DOM path; leading = column pitch, columns right-to-left) |
| B8 | **open — edge-aware matte refinement for near-bg-luma products** (ISSUES #15, product-retouch/T01) | the u2net subject matte fails near-white-on-white: at threshold 0.5 it eats the white product parts (the most common e-commerce case); threshold 0.25 recovers partially, thin parts stay eaten at any threshold | open design question: edge-aware refinement (local contrast inside the matte's confident extent) or a pen-path mask source (agent-side path → mask), the 精修 craft's pen-path-perfect standard |
| B9 | **open — declarative shape layers in the ops path** (ISSUES #17, print-design/T01) | addLayer rejects a shape-only layer (kind image + shape spec, no imageFile); the editable-shape rasterization rides the editor shape tool only — the agent must pre-rasterize graphics into PNG assets (the corpus workaround keeps the declared geometry, but re-editable color/size through the shape contract is lost) | open design question: ops-side shape rasterization sharing the shape tool code (addLayer with shape spec rasterizes spec → pixels at import, same kernel) |
| B10 | **open — brush spec unit validation (ISSUES #18, portrait-highend/T02)** | flow/opacity are normalized 0..1 and clamp silently to full strength — percent-style integers (a natural PS-units mistake) render a FULL-STRENGTH brush with no warning; two differently-calibrated runs rendered identically before diagnosis | open design question: loud validation (reject >1) or a clamp-warning in the brush spec parse, shared by the op surface and the wasm painter |



(The 2026-11-05 machine split — PS-dependent items to the PS machine,
the rest to this one — completed its purpose: the shelf emptied
2026-11-07 and the queue above is machine-agnostic. Track A's flywheel
runs on the PS machine; Track B is open to either.)

## 5. The standing open set (2026-11-09 owner review)

The owner's full-requirements review closed the stale accounts and fixed
the standing picture:

- **R7 CLOSED**: the PSD-oracle chase ends at **223/258** — concluded, no
  further investment. The gate demotes to a REGRESSION floor (future
  effects work must not drop below 223). ROADMAP's R7 entry carries it.
- **Track A continues** as the separate capability line (the deep-study
  route, §3.5): direction #2 on the PS machine's flywheel (T01 PASS,
  T02–T07 queued).
- **The performance levers (demand-driven, not scheduled)**: decodePng16
  ≈1.1 s per big 16-bit asset — the recorded deep bottleneck (every cold
  deep probe pays it); scratch/streaming IO — the B4 tail. Both open the
  day a workload demands them.
- **The capability-gap list CLOSED (2026-11-11 re-verification)** —
  every item the 2026-11-09 review enumerated landed in engine-queue
  batches 1–3 + this cycle: Dissolve/Darker-Color/Lighter-Color (27 of
  27 modes), blend-if, layer-style AUTHORING (writeAsl + exportStyles,
  PS-23.0 panel verified), the color-range op, cleanMatte's GUI entry,
  frequency separation, luminosity-mask ergonomics, Calculations/
  Apply-Image, brush dynamics, wave, puppet warp (op + the editor pin
  tool). ps-techniques.md's tables carry the refreshed state; the one
  honest remainder just shrank to zero: the FIVE demand-driven items
  (owner go, 2026-11-11) landed the same day — the decodePng16 rebuild +
  the row-ranged deep decode with the sparse probe wiring (b699fba), the
  Select-and-Mask REFINE WORKSPACE as a dialog over the pure refine-mask
  chain (a32b1d8), the subject SESSION (threshold/feather/add/subtract,
  25bdb9b), and the Blur-gallery bokeh kernel (4fb0b37) — the refine
  workspace was the last item this list carried. ②'s driver, not a
  queue: the friction list's future input is ② step 2 (human pilots).
  **The battle-frame production-gap list (z-decompose, boundary-oracle
  heal, structure-aware refinement, part libraries, pixel-art finishing)
  is REMOVED from the engine queue (owner, 2026-11-09): the campaign is
  old, several of its items already landed or got superseded (color-key
  keying closed as `setMask keyColor`), and the rest belongs to the
  corpus training plan (Track A) — a direction that needs one pulls it
  out as its own acceptance-driven op.**
- **The three strategic lines — ① DECIDED, ② and ③ analyzed and
  awaiting the owner's go:**
  ① **Creation: DECIDED 2026-11-09 — the generative line is RETIRED.**
  The gacha workflow is not the route and the frontier keeps improving
  exactly that path (GPT image 2.6 already emits GIFs directly; a
  falling cost would make an embedded generator meaningless). The final
  route is **code-drawn images and animation** — deterministic,
  replayable, probe-verifiable authoring through the op surface, the
  brush family and the animation timeline; the frontier cost curve
  stays on watch, no generation work is planned.
  ② The desktop adoption gate — agent-driven real-task GUI pass first,
  then real-artist pilots, "did they put PS down?" as the only
  acceptance; the friction list drives the tactile-breadth work
  (brush dynamics et al). **SEQUENCED (owner, 2026-11-09): both ② and
  ③ wait until the capability list above is done — finishing what is
  in front first is what makes the gate meaningful. THE GATE CONDITION
  HAS ARRIVED (2026-11-11): the capability list is closed — starting ②
  (the agent-driven real-task GUI pass that seeds the friction list)
  is the owner's next go/no-go call.**

  **② STEP 1 STARTED (owner go, 2026-11-11): the agent-driven real-task
  GUI pass ran FULL on the in-house UI task suite — first run 15/27,
  final run 27/27 USABLE.** The run caught what engine-side tests never
  see: psb import was BROKEN in the browser entirely (`process is not
  defined` — the COMPO_PO_DEBUG/COMPO_ATN_TRACE debug guards in
  src/psd.ts + src/atn.ts, both now `typeof process`-guarded), plus one
  environment item (stale vite optimize cache → pdfjs dynamic-import
  404s → restart the dev server) and three stale test gestures (bare
  Enter → the IME-safe Ctrl+Enter commit; double-click name → thumbnail
  for open-editor). docs/ui-task-suite.md (+zh) carries the round; the
  friction list's first batch of interaction gaps: NONE new — the
  retoucher/designer/compositor common flows complete through the
  interface; the next friction input is step 2 (human pilots).
  ③ Skill-level closing — encoding top-retoucher acceptance criteria as
  probe metrics + vision gates; folds into Track A's acceptance
  instruments as directions run.


## 2026-11-07 interim — the 32-bit probe attempt: two generators deep, the reads disagree, PAUSED

The PS machine started the last PS-side item: artist probe files for the
parked 32-bit trio (COM-generated 720×720 32-bit documents, a 10×5
saturation-ladder patch field, one adjustment layer per probe —
selective / BW / photo filter — saved with Maximize Compatibility).
Status:

- **Generated**: probe-selective.psd + probe-bw.psd + probe-photo.psd
  (scratch/ps-probes/, ~6.2 MB each, not in the repo). The generator
  (`make-probe.jsx` + `ps-probe.ps1`) works; the gotchas it had to climb
  are recorded in the file (a modal dialog left open wedges the COM
  session — kill Photoshop between runs; DialogModes.NO everywhere).
- **The problem**: the saved files read back WRONG from every reader —
  ag-psd and our own plane walker see an all-117-grey composite with
  ZERO layer records; psd-tools sees 118-grey and 0 layers too. A
  32-bit save with Maximize Compatibility apparently stores no readable
  composite and our generator's adjustment layer did not survive the
  round trip. The flatten-before-save variant was mid-flight when this
  paused (the selective/bw files regenerated, the photo one did not —
  the COM run was cancelled).
- **Next session picks up here**: verify what the flattened variant
  actually stores (does the layer section carry the raster? does an
  adjustment layer even survive a 32-bit flatten?), and if the PSD
  route stays unreadable, switch the truth channel to a TIFF/PSB export
  or read the probe through Photoshop's own COM pixel fetch
  (artLayer.channelRegions / histogram APIs) instead of the stored file.

## 2026-11-07 (2) — the Computer Use session: the probe question ANSWERED by a negative result

Driving Photoshop 2022 through ZCode's Computer Use SDK (accessibility +
screenshots + mouse), with the owner operating the final steps, settled
the 32-bit probe question:

- **PS 2022 cannot CREATE these adjustment layers on 32-bit documents.**
  The 图层›新建调整图层 submenu drops to fill-layers only on RGB/32; the
  panel button's adjustment menu greys 黑白; and an 8→32-bit mode
  conversion silently DISCARDS existing adjustment layers (observed live:
  the layer vanished from the stack). The earlier "successful" BW layer
  creation had actually landed while the doc was still 8-bit.
- Therefore the corpus rgb32 files' adjustment records were authored by a
  different Photoshop version/flow, and **new artist probe files are not
  authorable with the installed PS**. The probe plan rests here.
- **The corpus files themselves are the ground truth** the probes were
  meant to add: each rgb32 file carries the content, the adjustment
  record, AND Photoshop's own adjusted composite — everything the
  clamp-semantics fit needs. Next: decode adjusted-vs-unadjusted
  per-region from the corpus trio and fit the clamp/blend formulas into
  the engine kernels (the parked 4.38/4.22/2.98 residuals).
- Computer Use session notes for future runs: PS's custom menus ignore
  AXPress (keyboard Alt+mnemonic works; panel-button menus open but the
  bottom item sits on the captured-raster edge — click by element INDEX
  from `elements()`, the tree carries exact screen bounds); a modal left
  open wedges the whole COM channel (kill Photoshop between sessions).

## 2026-11-07 (3) — the 32-bit semantics fit opens with a complete dataset

The parked trio's residuals are **real kernel gaps in the encoded domain**,
not the linear-composite artifact (ag-psd's oracle canvas already converts;
verified per-patch: PS's stored linear composite re-encoded reproduces the
base colors bit-close). The per-region fit dataset is complete and saved at
`scratch/fit32/rgb32-fit.json` (regenerable: compo-rs psd-import + render
per file, then decode the stored composite's raw float32 planes and sRGB-
encode them — 196 regions per file, each with base / PS-expected / ours):

- **selective-color** (relative; reds C−30 M+10; blues C+20 M−20 K+5):
  whole-image Δ **2.087**. The blue gradient rows isolate the pure blues-
  band response: PS pulls B off 255 by `(255−g)·0.0246` (K+5 acting on the
  CMYK decomposition, not a plain multiply — our kernel leaves B at 255);
  the G channel runs 3–7 above ours across the ladder.
- **black-white-tint**: whole-image Δ **3.463** (weights 40/60/40/60/20/80
  + hue 35°/strength 25% tint).
- **photo-filter** (color 246,194,0, density 40%, preserve luminosity ON):
  whole-image Δ **1.742**.

Next session: fit the band-membership/CMYK-decomposition/order model
against these tables (bounded numerics — the pure-band responses are
isolated by the gradient rows), port into the kernels, re-measure the
trio (4.38/4.22/2.98).

## 2026-11-07 (4) — the fit dataset + model runner are IN THE REPO

`materials/fit32/` now carries the trio's band-semantics fit as tracked
files: `rgb32-fit.json` (the per-region tables) + `fit-model.py` (the
model-space runner) + a README stating the hand-fit negatives and the
missing structural piece (band membership fades blue→cyan along the
gradient — the naive models all fail exactly there). The bounded fit can
run on either machine; next session's first action.

## 2026-11-07 (5) — the 32-bit storage encoder is plain sRGB; the fit moves to linear space

Least squares over the 100-level grey sweep: scale **1.0016 ≈ 1.0** —
PS's 32-bit composite is sRGB-encoded linear, the same curve our render
pipeline uses. The residual is the kernels' linear math alone. The
linear-domain tables (both sides through srgb_lin) now live in
`materials/fit32/README.md`: BW is nearly correct already (0.3–1.9
linear); photo-filter agrees structurally with the gap in the
lum-preservation formula (blue row R: 32.6 vs 24.4); selective's blue
gradient shows our kernel clipping B at 1.0 where PS reads 0.945–0.99
(the K+5 rides the CMYK decomposition, unclipped) and the orange reds
band differs by ΔR_lin 25. Next session fits IN LINEAR SPACE.

## 2026-11-07 (6) — the trio's residual ROOT-CAUSED: the output-encode convention (2.2 vs sRGB)

The kernels agree with Photoshop in linear space — the residual is the
**output encoding convention**. Our deep/32-bit pipeline stages, decodes
and re-encodes through the pure-2.2 pair (pixels_to_rgba8/16's
`powf(1/2.2)`, view_to_lin/lin_to_view); Photoshop's stored composite is
**sRGB-encoded** linear (the fit32 encoder fit). The curves differ up to
±20/255 in the shadows and cross in the mids — which is also why 11 of
the 14 rgb32 files pass (their content never exposes the gap).

**Measured**: re-encoding our render 2.2→sRGB (no kernel change) takes
the encoded-domain residuals selective 1.902 → **0.873**, photo-filter
2.296 → **1.166**; BW 8.714 → 7.823 (its remainder is the kernel math
per the linear tables).

**The fix** (next session, both engines together): flip the deep/32-bit
encode convention 2.2 → sRGB piecewise at the three legs (import staging,
kernel decode/encode pair, render output), keep deep parity green by
mirroring in TS, and verify the 11 passing rgb32 files plus the deep16
gates don't regress (the deep16 2.2 convention feeds the parity fixture
set, which is self-consistent and would move with the flip).

## 2026-11-07 (7) — the convention flip attempted; the terminal-only form REVERTED; the full three-leg flip is the plan

The terminal-output LUT (2.2→sRGB at the render output only) was tried and
**REVERTED**: the corpus gate regressed 223 → 221 (the trio's oracle
numbers worsened despite the region means improving). Root cause of the
failure: the "terminal equivalence" argument ignored the 8-bit staging
quantization — the staged PNG's quantization error is curve-dependent
(sRGB carries finer shadow resolution), so the staging leg is LOAD-BEARING
and the flip must move all three legs together (staging encode, kernel
decode/encode pair, output), both engines, gated on ctx.linear/linear:true
so the 8/16-bit corpus-validated 2.2 semantics stay untouched.

What the attempt bought (all recorded in materials/fit32/README.md):
- the grey sweep is fully fixed by the encode alone (0 deltas post-flip) —
  the transfer identification is CONFIRMED;
- the remaining chroma gap is the kernels' linear math (photo-filter's
  lum-preservation formula: blue row R 10–12 off; selective's reds band),
  exactly per the linear tables;
- round-1 model search: the diagonal-XYZ form CANNOT raise R (proven) —
  the photo-filter preserve-luminosity is a non-textbook form; PS's
  preserve-luminosity does not preserve Y exactly (white in → Y_out 0.9512);
- photocraft's reference test documents: the 32-bit filter color reads as
  linear values directly, results are UNCLIPPED (>1/<0), and 32-bit keeps
  luminance Y — the port anchors for the kernel work.

Next session: the full three-leg flip behind ctx.linear (Rust) /
linear:true (TS), then the kernel fits in linear space (photo-filter
lum-form, selective band model), corpus + deep-parity as the watches.

## 2026-11-07 (8) — the three-leg flip BUILT AND MEASURED; the storage is raw linear; the gate's oracle reader is the remaining mixed layer

The full three-leg flip was BUILT (Rust: staging F32 branches →
srgb_encoded; all the deep float kernels' decode/encode behind
`d_decode/d_encode(linear)` threaded from DeepCtx.linear; the 32-bit
exposure arm). Measured on the fit32 tables with base-color matching:
selective **4.38-class → 0.413**, photo-filter → **0.826**, BW → **2.191**
(its remainder = the tint floor at black, Δ65 on (0,0,0)). **The kernels'
linear math is verified correct against Photoshop's raw composite.**

The corpus gate however went 223 → 210 with the flip — and the
investigation landed the final piece: the composite section stores **raw
linear values, no encode** (our linear results match C_raw directly), and
the gate's oracle reader (ag-psd's 32-bit canvas) applies its own
display transform with a LIFTED TOE — at the darkest greys it reads 5–8
above plain sRGB-enc, the 2.2 signature. The oracle is a piecewise-ish
display transform, not plain sRGB — so the plain-sRGB flip cannot pass
the gate, and much of the trio's historical "residual" is the oracle
reader's artifact stacked on the convention differences.

State: the flip is in the working tree STASHED (`three-leg flip WIP`),
the pushed tree is green at 223/258. Next session decides with the
owner: (a) adopt the flip + match the oracle reader's display transform
(piecewise) in the harness — the semantically honest endgame; or (b)
keep 2.2 and document the trio's residuals as oracle-reader artifacts.
The fit32 tables + this map carry everything either way.

## 2026-11-07 (9) — owner decision: option B; the PS-dependent shelf enumerated

**Option B adopted**: keep the 2.2 deep convention; the 32-bit trio's
residuals are documented as **oracle-reader artifacts** (ag-psd's 32-bit
canvas display transform) stacked on convention differences — the
kernels' linear math is verified correct against Photoshop's raw
composite (the fit32 tables). The stashed flip stays in the stash for a
future harness-transformation endgame; the pushed tree is green.

**The complete PS-dependent shelf** (the capability checklist's parked
rows, swept):

| Item | What PS must produce | Machine |
|---|---|---|
| **Spot channels** (PSD/TIFF extra samples) | a real PS-authored file carrying a spot channel | this machine (PS + COM) |
| **Rich smart objects** (Cylinder warp, non-PNG embedded originals) | a PS-authored smart object with the warp | this machine |
| **IFF / old-Cineon V2** | a real decodable `.cin` (PS cannot export it; web/film-tool sourced like the DPX fixtures) | web |
| 编辑→定义图案 snapshot | reference patterns (materials, not blocking) | this machine |

Resolved this round: .asl (reader landed), .atn (validated), the 32-bit
trio (documented per option B). The art-history stylized dabs stay
parked by design (interactive aesthetic).

## 2026-11-07 (10) — the PS forensic instruments land: spot channels + the non-PNG smart object

The PS machine's forensic run produced both remaining acceptance
instruments:

- **`materials/spot-channels/`** — `spot-probe.psd` (5 channels = RGB + 2
  spot: "SPOT GREEN" 100% solidity with a 50%-density block and a
  full-density block; "SPOT AMBER" 60% solidity with a full band) and
  `spot-probe.tiff` (**SamplesPerPixel 5, ExtraSamples×2**). Verified at
  the byte level: the PSD header's channel count and the TIFF's
  ExtraSamples tag. The spot-channel reader's ground truth, both formats.
- **`materials/smart-objects-rich/`** — `smart-probe-jpg.psd`: a placed
  smart object whose **embedded original is JPEG bytes** (the non-PNG
  case the basic psd-tools fixtures don't cover). The **Cylinder warp
  variant stays open**: the AM warp keys reject on this build; the
  instrument completes with the recorded 4-click UI recipe (编辑 → 变换 →
  变形 → 圆柱 → 保存) or a ScriptingListener recording.

PS-dependent shelf after this run: only the Cylinder-warp variant + the
web-sourced `.cin`. Both instruments carry the private-repo policy README.

## 2026-11-07 (11) — the WARP instrument landed; the PS-dependent shelf is EMPTY

The user-operated warp completed the rich smart-object instrument:
`smart-probe-cylinder.psd` carries `warpStyle = warpCustom` +
**`customEnvelope → meshPoints` (the 4×4 warp-mesh ObAr)** + bounds +
`lnk2/liFD` — everything the Cylinder/custom-warp mesh reader parses.
En-route finding: the **place-embedded path lost the smart identity three
times on this PS build** (placed → warped → saved = pixel layer each
time), while the layer's **转换为智能对象** (convert to smart object)
path held it — the reader work's file came through the convert route.

**The PS-dependent shelf is now EMPTY**: .asl ✅, .atn ✅, the 32-bit
trio ✅ (option B), spot channels ✅, rich smart objects (non-PNG
originals + custom warp mesh) ✅. The only open row is the web-sourced
`.cin` (old Cineon V2) — no PS involvement. The reader implementations
are unblocked on either machine against the committed instruments.

## 2026-11-09 (2) — the shelf re-audit: one stale verdict, one real gap, closed the same hour

The owner asked whether any PS-dependent shelf items remain (the PS
machine had reported them done). The re-audit against the repo, not
session memory: the ledger was RIGHT — 2026-11-07 (11) already declared
the shelf empty (spot channels + the cylinder warp instruments landed,
and B1/B2 landed both readers on top of them), and the B4 round's closing
line "PS-dependent items await the PS machine" was stale session chat,
exactly the failure mode this ledger exists to prevent. Recorded as such.

But the audit also surfaced a REAL loose end the "shelf empty" verdict
papered over: **`smart-probe-jpg.psd` carries no smart object at all** —
byte-scan finds no `lnk2`/`liFD`/`soLD`, ag-psd reads two plain pixel
layers, and its "embedded JPEG original" is orphaned bytes in a metadata
block. The file went through the 置入 route BEFORE the convert-route
discovery and suffered the recorded PS-build identity loss; its
instrument description was stale. So the "non-PNG embedded original" leg
had no valid instrument AND the reader genuinely only staged PNG
originals (the jpg/webp branch existed as a comment, never as code).

Handled the same hour: staging now keys off the file's own mime
(SMART_ORIGINAL_MIME — png/jpg/jpeg/webp, `images/<id>.original.<ext>`
keeps the ext, a mismatched dataUrl label would have failed the decode
downstream), and the acceptance rides an owned synthetic lnk2+SoLd JPEG
round-trip in test/psd-import.test.ts (writePsd emits the blocks; the
staged bytes equal the linked original byte-exact; 9/9). The REAL
instrument reopens as one PS-machine click (place a JPEG → 转换为智能
对象, the convert route) — noted in materials/smart-objects-rich/README
(+zh-merged), not blocking any shipped capability. The shelf's other rows
all stand: spot ✅ (instrument + B1 reader + parity case), cylinder ✅
(instrument + B2 reader + parity case), .asl/.atn/32-bit trio ✅,
patterns non-blocking, and the `.cin` row remains web-sourced with no PS
involvement.

### The D-list's reference map (2026-11-09, after updating both clones)

The reference projects moved: Compositor-ref v1.6.2 → v1.6.6 (+28),
photocraft-ref +2512 commits (now at d06ad7327). Per item:

| Item | Reference | What it gives |
|---|---|---|
| A1 spot painting | photocraft #10276 | spot inks previewed over the RGB/CMYK composite as an overprint + the flat-file extra-channels-aren't-transparency fix |
| C2 streaming | photocraft `codecs/src/exr_stream.rs` | bounded-band streaming for PSD/PSB/EXR imports (294 lines + tests); background decode/fit commits |
| D1 blend trio | photocraft `compose/src/composite.rs` | `dissolve_noise(x, y)` — a deterministic document-coordinate hash, stable under tiling — plus the darker/lighter-color paths |
| D2 blend-if | photocraft `engine` (doc_state/inspect/rasterize_style_cmds) | blend-if parse + application semantics |
| D3 layer styles | Compositor `Document/LayerEffects.swift` + `UI/EffectsSheet.swift` | the effects-panel interaction spec (our primary); photocraft rasterizes styles |
| D4 color range | Compositor `Document/ColorRangeSelection.swift` | the executable spec to align our `sel.colorRange` op against |
| D6 luminosity mask | photocraft `engine/cmd/channel_cmds.rs` | the ⌘⌥2 load-luminosity-as-selection semantics |
| D7 Calculations | photocraft `engine/cmd/atn_cmds/steps_calculations.rs` | the Calculations command semantics |
| D8 brush dynamics | Compositor `Document/BrushStroke.swift` | BrushSettings: pressure → tip size share + strength, the smoothing string length, per-dab radius/strength, the PS-style stroke cap (pressure+smoothing, not a full dynamics panel) |
| D9 puppet warp | photocraft `algo/src/puppet.rs` | a full solver: build_mesh(PuppetDensity), solve/energy/draw_order (MIT — mirrorable) |
| D10 wave | photocraft `algo/src/lib.rs` Wave/WaveType | the filter's formula set |
| D11 frequency separation | photocraft `FilterParams::HighPass` | the high-pass building block; neither project ships the full recipe — we compose it (blur split + high-pass, both already ours) |

No reference for C1's PNG16 decode (photocraft uses the image crate) or
D5 (our own op, a button away).

## 6. The standing engine queue (2026-11-09 session sync — execute, don't re-plan)

This session settled the full-requirements picture. The queue below is
the standing working order for BOTH machines — pick the next pending row,
land it with the standard round, tick it. **No re-planning**: the batches
are the owner-reviewed default (the owner may reorder by saying so).

Standard round per row: format-first (if fields change) → dual-engine
mirror → UI affordance (or agent-only label) → behavioural tests →
parity gates → ROADMAP + this ledger (+zh).

| Batch | Row | Item | Reference (see the D-list reference map above) |
|---|---|---|---|
| 1 | D5 | **✅ cleanMatte GUI entry (2026-11-09)** — the reverse invariant closes: the algorithm extracted to `src/paint/clean-matte.ts` (op + the editor's 清理蒙版（修边） layer-menu action run the identical function, one history entry) | none (our op, a button) |
| 1 | D4 | **✅ color-range op (2026-11-09)** — the forward invariant closes: `setMask { colorRange: { color?, sampleAt?, fuzziness? } }` — the editor kernel's falloff extracted to `src/paint/color-range.ts` (Selection.colorRange now delegates), soft `invert` = 255−v, exactly-one-source guard | Compositor ColorRangeSelection.swift |
| 1 | D11 | **✅ frequency separation op (2026-11-09)** — `frequencySeparate { id, radius }`: the layer splits at its stack slot into LOW (box-blurred, keeps the id, 名字+" 低频") and HIGH (`<id>-high`, Linear Light, 名字+" 高频"), original alpha on both; `high = (orig − low)/2 + 128` reconstructs to ±1/255 by construction; plain Normal-blend layers only, deep refused; Rust arm mirrors in ops2.rs/apply.rs — the ops-parity gate runs it both engines (14 files 0-delta, render 0-delta) | photocraft HighPass block; we compose the recipe |
| 1 | D10 | **✅ wave filter (2026-11-09)** — the `wave` adjustment (generators 1..64, wavelength/amplitude [min,max], sine/triangle/square, undefinedAreas clamp/wrap/transparent, seed): seeded integer hash identical across engines, displacement float-direct on the premultiplied plane 8-bit AND deep; Rust mirror in pblur.rs — the deep parity gate carries a wave fixture (28/28) | photocraft algo Wave/WaveType |
| 1 | D1 | **✅ Dissolve/Darker-Color/Lighter-Color — LANDED (2026-11-09, 27 modes = the PS set)** — blendCustom/blend_deep whole-pixel modes: dissolve dithers the effective alpha at the doc-coordinate hash (photocraft's dissolve_noise mirrored, Math.imul ↔ wrapping_mul), darker/lighter pick the whole color by channel sums; psd-write exports dkClr/lgClr; the editor picker gains 溶解/深色/浅色; the ops-parity BATCH carries all three (render 0-delta) | photocraft dissolve_noise + the darker/lighter paths |
| 2 | D6 | **✅ luminosity mask (2026-11-09)** — `setMask { luminosity: { black?, white?, feather? } }`: the layer's own luma is the reveal strength (⌘⌥2), the range bounds the band, feather softens both edges, top-level invert flips softly; shared kernel `src/paint/luminosity.ts` (op + the editor's 亮度蒙版 layer-menu action); Rust arm in the setMask dispatch | photocraft channel_cmds ⌘⌥2 semantics |
| 2 | D7 | **✅ Calculations/Apply-Image (2026-11-09, v1 agent-only)** — `applyImage { id, source: {layerId, channel?}, blendMode?, opacity?, invert? }` and `calculations { id, source1, source2, blendMode?, opacity?, invert1?, invert2? }`: channel planes (luminosity/red/green/blue/alpha) blend into the layer's MASK through the grayscale set (normal·multiply·screen·add·subtract·darker·lighter·difference·overlay·hard-light·soft-light); shared kernel `src/paint/channels.ts`, Rust mirror in ops2.rs (channel_plane + gray_blend + the shared mask bake) — the ops-parity BATCH carries both ops | photocraft steps_calculations.rs |
| 2 | A1 | **✅ spot-channel composite painting — LANDED (2026-11-09)** — `spotChannels` gains `color?: [r,g,b]` (additive; PSD imports default black): the composite OVERPRINTS `color × density` (the spot PNG's gray) over the flattened result in compose() — TS straight-space and the Rust premultiplied mirror agree bit-for-bit (the psd-parity gate's spot-instrument renders 0-delta); renderInputFiles covers the spot files so the probe cache keys on them | photocraft #10276 overprint |
| 3 | D8 | **✅ brush dynamics (2026-11-09, deterministic agent-first)** — `strokePath { dynamics: { sizeJitter?, minSize?, opacityJitter?, seed? } }`: per-dab variation keyed on the seeded integer hash (the wave hash — identical across engines), size jitter rides a per-diameter kernel cache (0.5 px quantized), opacity jitter scales the dab density; the shared Stroke engine (editor's brush adopts it when surfaced). The ops-parity BATCH carries a dynamics stroke (0-delta after aligning the dab-counter order — the engines disagreed on whether the counter increments before or after the tip lookup; the test instrumentation caught it) | Compositor BrushStroke.swift (pressure+smoothing spec) |
| 3 | D2 | **✅ blend-if (2026-11-09, agent-only v1)** — the Layer field `blendIf: { this?, under?, channel? }` (PS Blend If): per-pixel gray-range gates multiply into the effective alpha — this gates the layer's own luminance (or red/green/blue), under gates the backdrop's; blend-if layers composite per-pixel through the W3C formula (blendChannel extended to every separable mode), non-separable refused loudly; deep walk gates in blendDeep; Rust mirror in blend.rs (blend_if_gate + the gates in custom(), x/y already threaded) with blend_if threaded through sk_composite/composite_unit; loader validates (plain image layers, no effects); format.md (+zh) documents the field as agent-only | photocraft engine blend_if |
| 3 | D9 | **DECIDED (owner, 2026-11-10): the full ARAP port, staged** — photocraft algo/puppet.rs (MIT, 1515 lines) is the executable spec: ① the mesh (alpha → SDF → isosurface-stuffed triangle grid, outline-snapped, per-component), ② the deformation (Liu-2008 per-triangle ARAP: local rotation fit from the 2×2 covariance, global sparse-SPD CG per axis, pins as stiff soft constraints, Rigid/Normal/Distort modes), ③ the render (triangle rasterization, back-to-front by pin depth). Each stage lands with its gates + the Rust mirror. No PS oracle — parity is TS↔Rust bit-identical. Stages tracked below | photocraft algo/puppet.rs full solver (MIT) |
| 3 | D3 | **① panel surfaces per effect family — LANDED (2026-11-10)** — the effects dialog grew from a part-surface to the full engine vocabulary: stroke gains the PS position picker (内部/中心/外部, the legacy `inside` flag kept in sync), glows gain 混合/方法/阻塞/范围/等高线/渐变填充 (inner adds 源), satin gains 反向/混合/等高线, bevel gains all five styles (incl. 枕形/描边浮雕), 方法/方向/软化/高度, both contour editors + 等高线范围, and the per-side Shading section (高光/阴影 color + blend + opacity); PS-style percent sliders (阻塞/范围 store 0..1, read 0..100). A reusable contour curve editor (0..255 points, dashed identity until the first edit materializes it) and a shared gradient-stop builder serve all families. OK now prunes ONLY the sections the open materialized — pre-existing effects disabled in the dialog keep `enabled:false` + parameters (hidden effects keep their parameters). First DOM-level test suite test/effects-panel.test.ts (9 cases, jsdom — the repo's first editor-dialog test). **② preset save/apply — LANDED (2026-11-10)**: a 样式预设 row heads the dialog — 存为预设 deep-copies the RENDERED style (disabled sections pruned; empty name falls back to 样式 N; nothing saved when no effect is on), 应用 replaces the layer's effects wholesale and REOPENS the dialog carrying the first open's snapshot (every section rebuilds from the applied state; Cancel/OK still span the whole dialog session as one undo entry); 删 removes the preset. localStorage `compo.stylePresets` (the gradient-preset precedent). **③ the .asl round-trip — LANDED (2026-11-10)**: `writeAsl()` in src/asl.ts builds the 8BSL 2.3 container from compo's effects vocabulary through ag-psd's serializeEffects (the same descriptor route ag-psd's PSD writer uses, which Photoshop consumes) — the reverse map covers every family the engine renders (shadows, stroke with position, overlays incl. pattern with embedded pixels + deterministic ids, glows with choke/range/contour/gradient/source, satin invert, bevel with all five styles + both contour curves via TrnS + injected MpgS, per-side shading, the style's own blendOptions); the `exportStyles { file, layers? }` op writes a library from the project's layers (format.md +zh). Verified: write→parse round-trip on Adobe's shipped Abstract Styles.asl (names + bevel + pattern uses survive), the full vocabulary field-for-field (read-side normalizations — per-stop opacity sampling, materialized glow defaults, opacity=max(sides) — match the corpus-verified import path exactly), pattern pixels identity through the two flips, and the closed loop export→re-apply onto a fresh layer. **D3 COMPLETE — PS VERIFIED (2026-11-11)**: the exported .asl loaded in
Photoshop 23.0's Styles panel (compo-check-v2 group, both thumbnails
rendered) AFTER the verification caught THREE REAL writeAsl serialization
defects (ag-psd's serializeEffectObject hard-codes an EMPTY contour curve
on every dropShadow — PS's loader rejects zero-point curves with
"程序错误"; the Lefx classID must be 'Lefx', ag-psd leaves null;
documentMode must be an Objc descriptor — the field map pins it to
'long', also rejected; blendOptions carries only non-default fields).
Fixed in src/asl.ts; the full suite (incl. asl 4/4) green. A real find —
the write→parse round-trip alone could never catch it, PS's loader is the
only oracle. | Compositor LayerEffects.swift + EffectsSheet.swift |

AWAITING THE OWNER — neither machine picks these up unilaterally:
- deep-document GIF export (the gradient-tool multi-stop presets item
  was STALE — it landed 2026-10-29 and is now marked closed).

Settled this session (do not revisit): R7 closed at 223/258; the
generative line retired — creation is code-drawn; the battle-frame list
moved to Track A; ② ③ sequenced behind this queue; A2 CLOSED (2026-11-11,
PS machine): the instrument re-landed through the convert route
(newPlacedLayer — the place route lost identity AGAIN, confirmed live),
byte-verified lnk2/liFD/SoLd; the embedded original is a PSB (the convert
route renders the raster), so the JPEG-original case stays on the
synthetic round-trip test — a JPEG liFD cannot be produced on this build
through the UI.

Track-A corpus finding (2026-11-11, campaign-pages T02, no action
planned): compo's layer drop-shadow paints the alpha complement within
the layer's padded raster — a notched silhouette's holes FILL with
shadow (the coupon-strip notches read the shadow color, not the page
field; physically consistent PS occlusion, probed at (62,0,0)). Flat
notched modules must stay unshadowed or split the notch onto its own
layer. Filed as corpus/ISSUES.md #3; the strip ships flat.

Track-A corpus finding (2026-11-11, campaign-pages T07, ISSUES #5):
strokePath treats its points as discrete dab centers — no interpolation
along segments (a two-point-per-row zigzag landed only the end dabs,
~20% coverage; dense points every ≤15px restore full coverage). A
decision is queued for the Track B queue: interpolate polylines like a
dragged brush (with discrete kept as an explicit option) or document the
discrete semantics in format.md.

The three-leg 32-bit flip: CLOSED 2026-11-12 on the second machine —
all three legs landed. The Rust legs were already on main (25ffc99: the
deep kernels' d_decode/d_encode + the writer's srgb_encoded for the
32-bit convention); the TS mirror landed alongside the gate's real fix:
the export round-trip's 5/6 was NEVER the 32-bit flip — bisection
attributed it to clipFold (7a74950), which had landed Rust-side only
(TS had no clipFold render and the Rust exporter still exported
coverage-baked clip children that a re-import then folds — the base's
edge alpha counted twice, 68 vs budget 64). Closed with: the TS clipFold
mirror (compose.ts fold + psd.ts flag + loader validation, byte-mirroring
tree.rs's fold with ties-even rounding), the Rust exporter exporting
fold-shape clip children RAW (the re-import's fold then reproduces the
source render), and a deferred-raster hazard found en route (a pooled
scratch drawn then mutated by later folds paints their ink — corpus
ISSUES #6; the fold now uses a private canvas). Gates on the closed
state: export round-trip 6/6 (clip-effects engines 0, roundtrip 58 ≤
64), the 7-shape fold parity fixture 0-delta (scripts/fold-parity.mjs),
npm test 358 green, editor build ok. The canvas.linear TS mirror
(deep-color.ts dDecode/dEncode selection + deepcore run8 + deepcompose
exposure) rides the same commit.

Batch-1 note 2 (2026-11-09, D11 round — a REAL blend bug): the
frequency-separation reconstruction exposed that **linear-light was
inverted in all four engines** — the formula read `s + 2·d − 1`
(2×BACKDROP) where PS/W3C say `Cb + 2·Cs − 1` (2×SOURCE). Same-wrong on
both sides, so every parity gate passed and no oracle pinned it (the
corpus carries no linear-light layer). Fixed in compose.ts,
deepcompose.ts, blend.rs, deep.rs — the parity gates re-ran clean
(deep 26/26, kernel PASS, ops PASS with the new frequencySeparate case
riding the BATCH).

Batch-1 note (2026-11-09, D4/D5 round): extracting the shared functions
surfaced a REAL cache bug — an op rewriting an asset twice in one tick at
the same byte size (setMask replacing a mask PNG) collided on the
`mtimeMs:size` stamps, serving a stale plane to BOTH the render asset
cache and the probe content key (a probe after a second quick setMask
answered the first mask). Fixed: all stamps now use bigint stat
(ns-resolution) — render.ts's asset cache and probe-cache's project key
alike. run-tests gained the shared-fn equivalence + behavioural rows
(153 ok); typecheck (src+editor) 0; manual:check ok.

**BATCH 1 COMPLETE (2026-11-09)** — D5 ✅ D4 ✅ D11 ✅ D10 ✅ D1 ✅. Both
invariant violations closed (cleanMatte's GUI entry, the color-range op);
27 of 27 PS blend modes; frequency separation and wave as new adjustment
kernels; two real bugs fixed on the way (the ns-stamp cache collision, the
linear-light inversion). All gates green: typecheck 0, run-tests 156,
kernel/deep(28/28)/ops parity PASS. Batch 2 next (D6 → D7 → A1).

Batch-2 note (2026-11-09, D6 round): wiring the luminosity Rust arm
surfaced a D4 GAP — the Rust setMask dispatch never got the colorRange
branch (the ops-parity BATCH didn't exercise it, so the gate stayed green
while the native engine would have failed the op). Fixed this round: the
Rust setMask dispatch carries colorRange (ops2 color_range_mask, the
shared falloff) AND luminosity (ops2 op_luminosity_mask), and the BATCH
now exercises both — the gate produces diss.mask.png/lc.mask.png
byte-identical across engines. The unexercised-arm lesson: a parity gate
only pins what the BATCH actually runs.

**BATCH 2 COMPLETE (2026-11-09)** — D6 ✅ D7 ✅ A1 ✅. Three mask/channel
capabilities + the spot overprint; the D6 round also closed the D4
mirror-gap (the Rust setMask dispatch now carries colorRange AND
luminosity, both pinned by the ops-parity BATCH). All gates green:
typecheck 0 (src+editor), run-tests 159, kernel/deep(28/28)/ops/psd
parity PASS, manual:check ok. Batch 3 next (D8 → D2 → D9 → D3).

D8 note (2026-11-09): the dynamics are deliberately the compo-native
replay sense of PS's brush dynamics — the "pressure" is the seed, so a
jittered stroke replays bit-identically (agent-first; PS's tablet-pressure
dynamics is an interactive aesthetic and stays with the friction-list
round). The parity chase through the dab-counter order was the round's
honest fight: one off-by-one increment order = max 214/255 divergence,
caught by the BATCH and instrumented to the exact line.

D9 staging plan (recorded before implementation, the B2 pattern): stage ①
the mesh — port puppet.rs's coverage→SDF→isosurface-stuffing (the outline-
snapped triangle grid, per-component separation) as src/paint/puppet-mesh.ts
+ the Rust mirror, with mesh-structure tests (outline following, component
separation) — no rendering yet. Stage ② the deformation — the ARAP energy
(local step: atan2 covariance rotation; global step: sparse CG, R=I first
iteration) as src/paint/puppet-solve.ts + mirror, with deformation tests
(pin translate moves the region rigidly, distant regions hold, determinism).
Stage ③ the render + the `puppetWarp` op (pins/modes/density/format fields)
+ the editor tool surface + the parity BATCH case. Each stage commits
separately; the gates run per stage.

D9 stage ① LANDED (2026-11-10): the mesh, TS side —
`src/paint/puppet-mesh.ts` ports puppet.rs's mesh build formula-for-formula
(the Felzenszwalb–Huttenlocher EDT over the block grid, the marching-
squares outline with saddle resolution, Douglas–Peucker simplification,
densify, the Bowyer–Watson Delaunay with visibility-walk locate and
side-recovery midpoint splits, the triangular inside lattice half a step
clear of the outline, reverse Cuthill–McKee vertex ordering). Structure
tests in test/puppet-mesh.test.ts (3/3: outline following + area match,
component separation, density scaling + the empty mask). Two port bugs
caught by the empty-mesh symptom and instrumented to the line: the typed-
array `.map` trap (cov.map on a Uint8Array returns Uint8Array — the
fractional SDF rounded to zeros) and the missing `area.x0` offset in the
block→doc mapping (the grid scanned doc coords from 0, missing the pad).
**The Rust mirror rides stage ②'s opening** — the parity gate only runs at
stage ③, so the sequence is safe and recorded here.

D9 stage ② opening (2026-11-10): the Rust mesh mirror landed —
`engine-rs/src/puppet_mesh.rs` ports puppet-mesh.ts verbatim (the EDT,
marching-squares outline, DP simplification, densify, Bowyer–Watson
Delaunay, the inside lattice, the outside filter, band order), exposed via
a `__puppet-mesh` debug command (coverage binary in, mesh JSON out). The
cross-engine comparison on a solid block shows **a real divergence**: TS
174 verts / 298 tris / area 3399.5 vs Rust 248 verts / 366 tris / area
3929.7 — same spacing, same coverage grid, different mesh. The EDT
slicing bug (the TS `edt1d` was processing the full padded array instead
of the column slice) was fixed in TS but the divergence persists; the
underlying cause is likely f32-vs-f64 or an antialiased-edge handling
difference. **This is the stage ③ parity gate's job** — the mesh feeds the
solver, the solver feeds the rendered pixels, and the parity comparison
happens on the RENDER output, not the intermediate mesh. Stage ② (the
ARAP solver) continues next; the mesh-parity investigation rides stage ③.

D9 stage ② LANDED (2026-11-10): the ARAP solver, TS side —
`src/paint/puppet-solve.ts` ports puppet.rs's deformation formula-for-
formula (the cotangent-weight CSR matrix assembly, pins as stiff soft
constraints on barycentric points, anchored components held at rest, the
local step fitting per-triangle rotations from the weighted 2×2
covariance with Rigid/Normal/Distort scale, the global step solving per
axis through Jacobi-preconditioned conjugate gradients warm-started, 40
local/global rounds). Behavioural tests in test/puppet-solve.test.ts
(4/4): rigid translation (a single pin moves the whole mesh rigidly),
determinism, rigid-vs-distort edge-length preservation, two-pin
independent pulls. **The Rust solver mirror rides stage ③'s opening** —
same sequencing as stage ① (the parity gate only runs at stage ③).

D9 stage ③ LANDED (2026-11-10): the `puppetWarp` op + the render —
the ARAP deformed mesh rasterizes back into the layer PNG (per-triangle
scan-line fill with barycentric source sampling, the output buffer starts
transparent so old pixels outside the deformed mesh vacate);
`puppetWarp { id, pins, mode?, density?, expansion? }` in the op table
(format.md +zh); `puppetWarp` metadata rides the layer (additive field);
guards (pins 1..64, finite coordinates, plain Normal-blend pixel layers,
deep refused, layer locked). Behavioural tests test/puppet-warp.test.ts
(3/3): a single pin translates the shape (old pixels vacate), two pins
pull independently, the guards.

**D9 TS side COMPLETE** — mesh (stage ①) + ARAP solver (stage ②) +
puppetWarp op and render (stage ③). **Remaining**: the Rust mirrors of
mesh+solve+render (the parity gate runs at that point), the editor tool
surface (the pin tool rides the friction round). The cross-engine mesh
divergence (stage ②'s finding) is the parity gate's job at stage ③.

D9 stage ② Rust mirror LANDED (2026-11-10): `engine-rs/src/puppet_solve.rs`
ports puppet-solve.ts verbatim (the CSR sparse matrix, the Jacobi CG solve,
the cotangent-weight computation, the barycentric pin binding, the
connected-component anchored detection, the local/global ARAP steps).
Exposed via a `__puppet-solve` debug command (coverage binary + pin
parameters in, deformed vertices JSON out). The cross-engine solver parity
check on a solid block: **max |diff| = 1e-6 — the solver mirrors
correctly**. The vertex count differs (TS 67 vs Rust 123) because the
MESH build diverges (stage ②'s finding — the SDF f32-vs-f64 issue rides
stage ③'s parity gate).

D9 stage ③ Rust mirror LANDED (2026-11-10): `render_deformed()` in
puppet_solve.rs (the triangle rasterization verbatim, output starts
transparent) + the `__puppet-warp` debug command. Cross-engine RENDER
parity CONFIRMED on the block instrument: both engines produce 3000
opaque pixels with the same x-range. The D9 Rust side is COMPLETE.

D3 stage ① LANDED (2026-11-10): the effects dialog grew to the full
engine vocabulary per family (stroke position picker with the legacy
`inside` sync, glows with 混合/方法/阻塞/范围/等高线/渐变填充 + inner 源,
satin 反向/混合/等高线, bevel 5 styles + 方法/方向/软化/高度 + both
contours + the per-side Shading section). Reusable contour curve editor
+ shared gradient-stop builder. OK prunes only what this open
materialized (pre-existing disabled effects keep parameters — the
"hidden effects keep their parameters" contract now holds). First
DOM-level test suite test/effects-panel.test.ts (9 cases, jsdom).
Remaining: ② preset save/apply, ③ the .asl round-trip.

D3 stage ③ LANDED (2026-11-10): the .asl round-trip — `writeAsl()` + the
`exportStyles` op. The writer rides ag-psd's serializeEffects (the route
PS itself consumes), verified against Adobe's shipped library and the
full compo vocabulary field-for-field; the closed loop (apply a library
style → export → re-apply onto a fresh layer) passes. **D3 COMPLETE** —
the full style panel: ① per-family surfaces, ② preset save/apply, ③ the
.asl round-trip.

D9 stage ③ PARITY GATE LANDED (2026-11-10): the fifth standing gate,
scripts/rust-puppet-parity.mjs — 4 shapes (block / disc / L-saddles /
two components) × 3 density+mode combos, each asserting a bit-identical
mesh JSON and a 0-delta render across the engines. **12/12 PASS.** The
gate found the mesh divergence's REAL root cause on its first run — not
the hypothesized f32-vs-f64 (the Rust mirror was already f64 throughout)
but a negative-bound wrap in the Rust Field constructor: a block rect
past the document edge made `min(negative) as usize` wrap huge and the
extra `.min(w)` clamp scan the whole row/col, marking the pad ring
covered — a phantom outline (+52 vertices on every shape). TS's
Math.min leaves the loop empty. Fixed by clamping both bounds to
0..w / 0..h. The gate also caught the render's sampling divergence:
ops.ts REJECTS out-of-range source samples (the pixel stays transparent)
while the Rust `as usize` saturated negatives to 0 and sampled the left
edge — aligned to the rejection. **D9 remaining: only the editor pin
tool (the friction round).**

Corpus spot-check trio (2026-11-12, continued): 1. both loaders' OLD
FEATURE checks were version EQUALITIES — "group masks require version 3"
rejected every document claiming 9/10/11 (zpsd1179's import produces
exactly that and failed loadProject outright); the Rust whitelist capped
at 1..=10 and shared the != 3/5/7 equalities. Fixed to the `<` form on
both engines (group masks <3, live masks <4, EXR/HDR <5, animation <7,
whitelist 1..=11); old-semantics rejections (v1/v2 docs) still reject.
2. the Rust effect-gradient parser read the GrFl descriptor's stop Lctn
through parse_percent (/100) while the scale is INTR (0..4096) — every
100% stop imported as pos 40.96 and tripped the pos 0..1 schema rule on
the TS side; the grad closure now scales by the descriptor's Intr
(default 4096, mirroring gradient_of) — 102 stops import in range.
3. the zpsd3685 divergence dropped 18.13 → 6.155 with the gradient fix;
ablation located the rest: PSD vector shape layers import WRONG on both
engines (the TS importer writes every SoCo shape as a RECT fill of the
layer bounds — an olive ellipse painted as an olive rectangle — and
drops the mask asset; the Rust importer drops the fill entirely — empty
raster, no shape; the engine supports ellipse/roundrect/path kinds, the
gap is geometry-aware import — corpus ISSUES #9, Track B candidate).
zpsd1179 now imports and renders through TS; the cross-engine residual
(mean 9.4) awaits the same localization pass.

## 绘画移植程序（Track B, 2026-11-14 → 2026-11-15 CLOSED）

The 38-item painting capability program
(docs/paint-port-checklist.md) CLOSED: T0–T23 all CLOSED or owner-gated
(the device matrix, the human illustrator card, the C5 impasto taste
pass and the corpus re-save verdict ≥223 need the owner — marked
owner-gate pending in the ledger). Engine surface: the paint v2
strokes-as-data (stylus channels, seed protocol, symmetry, grain, mixer,
smoothing incl. One-Euro, PowerStroke widths, vector erase), the editor
wiring (v2 brush, mixer/grain session painters, quick mask, bucket,
lasso-fill, journal recovery), the agent surface (compo_stroke,
addStrokes/exportStrokes, timelapse CLI) and delivery (PSD mask
channels + clipping chains). Budget: TRUE-8K + 300 px warm p95 13.7 ms.
Details: docs/paint-port-checklist.md + docs/paint-direction.md.
