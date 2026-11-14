# The photocraft paint study — reference refreshed, engine spec read, porting plan (2026-11-14)

[English](photocraft-paint-study.md) | [中文](photocraft-paint-study.zh-CN.md)

Follow-up to the [paint direction](paint-direction.md): the owner asked why
compo lacks painting capability despite holding photocraft as a reference,
asked for the reference to be refreshed, and asked for a complete study that
turns it into our capabilities. This document records the refresh, the
study verdicts, the honest boundary of the reference, and the porting plan.
It **amends** paint-direction P1's parity-gate wording (see §7.1).

## 1. Why "having the reference" ≠ "having the capability"

Three reasons, all verifiable:

1. **A spec ports itself never.** The standing rule reads photocraft as a
   spec, not a dependency; every port costs a gated cycle (implementation +
   tests + bilingual docs + parity). Until this week painting had no
   charter, so no cycle was ever scheduled for it.
2. **The campaign scopes excluded it, by owner decision.** The 2026-11-01
   Rust-engine campaign was explicitly scoped to "exactly the CURRENT
   capability, both surfaces" (ROADMAP R7 closure quote: 按当前已有能力下，
   完成一个完美的产品); the 2026-11-05 direction decision retired the
   oracle chase and made the task corpus the main line. Brush depth was
   in neither scope.
3. **The timeline**: `crates/paint` was born **2026-09-30** (their commit
   `16941f719` "one-shot"), so it WAS inside our 2026-11-03 snapshot —
   present, unread, unported. The gap was always scheduling, not access.

## 2. The refresh

`../photocraft-ref` updated `d06ad7327` (2026-11-03 snapshot) →
`5b27ff6fe` (2026-11-14): **2,108 commits in 11 days**, on `main`
(the clone had been left on a detached HEAD; it is now tracking
`origin/main`). The corpus clone (`../photocraft-corpus`) stays pinned at
`b2e1dcb` per the gate — untouched.

Paint-area changes in the window (crates/paint: 21 files, +1,195 lines):
catch-up-on-end default off (#11887), airbrush build-up rate + click = 2
dabs (#11886), Smudge tool Mode dropdown (#12959), stroke step cap 2²¹
(#11195), sampled-tip per-row span rasterization ≈2× on big imported
brushes, bit-identical (#10010), per-stroke dab-area budget + clip
rect (perf/paint-stroke-budget), sequential-dab working-copy budget
refused before reading (#11070), Mixer empty-layer wet click = full-strength
dab (#11944), Color Replacement anti-alias off (#11917), Background
Eraser CMYK ink-precision semantics (#12352).

## 3. What `crates/paint` is (the executable spec, verified)

Rust, MIT/Apache-2.0, ~12 k lines + ~100-test `brush_tests.rs` pinning
behavior against measured Photoshop dabs. Layer L2 in their architecture
(pure algorithm crate; deps: geom/color/raster + serde/rustc-hash/rayon;
wasm-safe serial path). Key models, all with file pointers in the sibling
repo (`photocraft-ref/crates/paint/src/`):

- **StrokePoint** `{x, y, pressure, tilt_x, tilt_y, rotation, wheel, time}`
  (lib.rs:51-65) — the pen as data; **Dab** carries alpha(=flow)/opacity
  (cap)/angle/roundness/flip/color/depth/index (lib.rs:87-112).
- **Dynamics = sensor→curve→scalar** (dynamics.rs): every parameter
  (size/angle/roundness/opacity/flow/wet/mix/depth/count/fg-bg-color)
  is a `Dynamic{jitter, control, fade_steps, minimum, curve}` — control ∈
  {Off, Fade, PenPressure, PenTilt, StylusWheel, Rotation,
  InitialDirection, Direction}, each with its own monotonic cubic
  ResponseCurve (curve.rs, Fritsch–Carlson, ≤16 pts). Quick shortcuts
  `pressure_size` / `pressure_opacity` for PS's two checkboxes.
  This is exactly the owner's item 1 (per-channel toggle + mapping curve).
- **Points→dabs pipeline** (DabGenerator, dynamics.rs:788-868): Smoothing
  (pulled-string ≤100 px / exponential with 16 ms sub-stepping catch-up /
  catch-up-on-end default off / adjust-for-zoom; **pose travels WITH the
  smoothed position**, #5713) → Pose overrides → PathWalker (distance
  spacing, speed spacing 8 ms/dab when Spacing unchecked, airbrush
  time steps at build-up rate, aliased pixel-grid with 8-connected
  bridging) → DabBuilder (count 1..16, size/angle/roundness/flip/scatter/
  transfer/color/texture-depth per dab, Brush Projection + Tilt Scale
  from tilt, per-dab HSV color jitter). Chunking-invariant by
  construction (streaming tests pin it).
- **Determinism = pure hash**: every random value is
  `rand01(seed, dab_index, stream)` over SplitMix64 with 20 named streams
  (rng.rs:37-58) — chunk-independent, thread-independent, replayable.
  Seed = op param or hash(points) (brush_cmds.rs:236-239).
- **Dabs→pixels** (render.rs): sparse 64×64-tiled stroke buffer of
  coverage (+pre-multiplied local-channel color); accumulate
  `nv = c + v·(ceil−c)` toward the dab's opacity ceiling (**flow vs
  opacity semantics**); stroke-level masks (Dual Brush / texture non-
  per-tip / **Wet Edges as stroke-wide depth max**, #2088) applied at
  composite; whole buffer composited once at stroke opacity × selection.
  TipProfile falloff `soft_exp(u)=(1−u/64)⁶⁴`; **measured** hardness→
  (r0, shoulder) table from PS 27.11 single dabs (lib.rs:150-151);
  sampled tips via mip pyramid + per-row span clipping; sub-pixel 4×4
  area sampling for tiny tips; 8-bit dithering; aliased pencil path with
  pixel-grid dabs.
- **Budgets**: MAX_STEPS_PER_STROKE 2²¹, per-stroke dab-area 2³¹ px²
  (refused dabs skip, don't abort), clip rect, sequential working-copy
  4 GiB refusal before reading — the large-canvas safety shape.
- **Live API**: push/finish + composite(pre, target, all|dirty) +
  `tail_preview` + `composite_live` (returns damage + tail rect) +
  union passes for symmetry (`union_max` so overlapping axis dabs share
  one opacity ceiling) — the incremental/live machinery an editor needs.
- **Mixer brush** (mixer.rs): reservoir/amount/pickup(load)/wet/mix/flow,
  spatial 64×64 tip-space load, pickup rate 0.25, depletion
  `amount ×= 1 − 0.08·(1−load)`, auto clean/load; **SMudge** (retouch.rs)
  carry buffer + strength re-pickup + finger painting + blend-mode smudge.
- **Presets** (presets.rs): 4 groups × 30–40 builtin brushes, tips and
  textures **procedurally generated** (procedural.rs: chalk/charcoal/
  spatter/bristle/rake/sponge/leaf/grass/star tips; Noise/Canvas/Paper/
  Dots patterns) — no brush files shipped; presets are plain JSON
  (camelCase, serde-default), `picked_over` + 12 section locks = PS's
  locked-sections behavior.
- **Symmetry** (symmetry.rs): mirror axes only (Vertical/Horizontal/Dual/
  Diagonal, optional center + rotation, pose-preserving passes) —
  **no radial**. Our radial/mandala requirement must spec from PS/Krita,
  not photocraft.
- **outline.rs**: brush-cursor tip outlines (50% coverage contour =
  `half_coverage_radius` — the PS "Normal" cursor ring), marching squares
  over resampled sampled tips.

**Porting difficulty tiers** (from their imports):
self-contained → curve/rng/tile/brush-model/presets/procedural/dynamics/
symmetry/outline/render-coverage; medium → render composite loop (needs
blend/format), mip_cache, retouch; heavy → mixer/replace/bg_erase (drag
in CMYK/Lab native-channel semantics — compo needs only the RGB side
first).

## 4. The honest boundary — what photocraft itself hasn't finished

Their own worklist (`docs/gaps.md` G4 + `docs/brush-parity.md` +
`docs/target-app-parity.md`) says breadth ≈90%, usable-for-real-work
≈55%, remaining 100–180 h. Open, so NOT verified spec:

- Latency: big-brush jank (#2619/#1994), cursor lag (#2566/#1343) —
  perf budgets P13/P16/P33 all failing; **only 3/90 perf scenarios pass**.
- Windows: tilt/rotation unavailable (WM_POINTER path reads pressure +
  barrel flag only; WinTab 1.4 exists for the Ink-off case), pressure
  "jumps" (#2046), width banding (#1776).
- Feel: interpolation/smoothing not PS-equal (#2138/#2057), soft-edge
  falloff differs (#2149/#1619), tip rotation not driven by pen rotation
  (#1301).
- Mixer Brush: no real-time drag result (#3627/#2247) — their last
  TOOL-213 item.
- Art History Brush partial (8/10 styles, no per-dab pressure);
  special tips (Erodible/Airbrush/Bristle) unreviewed (#1660); symmetry
  Wavy/Circle/Spiral/Radial/Mandala missing (#2704); no timelapse
  (zero hits repo-wide); video timeline ~0%.
- **Internal contradiction to verify at port time**: brush-parity.md
  still lists image-file brush tips (TOOL-213-12) and per-control
  pressure curves (TOOL-213-11) as missing, while the CI-generated
  scorecard marks both done (#3279/#3294). Scorecard is the authority;
  verify against real files when we port those tickets.

Consequence for the port: **port the pinned behavior (tests are the
oracle), treat their open issues as our risk list, and finish past them
where compo's own requirements demand it** (e.g. our Windows Ink input
pipeline work covers their #2046-class problems from the browser side).

## 5. The agent-driving surface (what compo's P4 adopts)

`docs/control-protocol.md` (891 lines) + `crates/automation` (MCP over
rmcp) + `crates/engine/src/cmd/brush_cmds.rs`:

- **Two-layer driving**: structured commands (`engine.execute`, params
  ARE the document) and a simulated pen (`ui.pointer {events:[{kind,
  x, y, pressure?, tiltX?, tiltY?, rotation?}]}`) — and the simulated
  pen rides the SAME ToolEvent path as a real pen (zero divergence).
- **Engine stroke commands**: `paint.stroke`/`paint.pencil` with points
  `[x, y, pressure?, tiltX?, tiltY?, rotation?, timeMs?, wheel?]`,
  brush/preset deep-merge, mode incl. behind/clear, seed, target
  pixels/mask/filterMask/quickMask/channel; per-tool remembered brushes;
  `tools.setBrush` deep-merge; `paint.mixerBrush` with replayable
  `mixerState` capture.
- **Seed protocol** = the determinism contract: seed param or
  hash(points); `LiveCommit` adopts the live-rendered pixels only when
  (command, doc id/rev, seed, points, settings) all match — else
  re-renders from the same seed, pixel-identical. This is the
  preview==commit AND replay==pixels foundation. compo's strokes-as-data
  (paint-direction §P1) folds straight into this model.
- **Recording = the journal**: stroke commands are `journal: true`;
  Actions record = copy replayable journal entries; replay is
  pixel-identical because of the seed protocol. (Their answer to our
  item 35; our item 34 timelapse stays uniquely ours via v12 timeline.)
- **Timeout semantics** explicitly two-typed (`not run` vs `no reply`),
  bridge timeout 55 s < server 60 s, edits never auto-retried, reads
  retried once — matches compo's opId replay design.
- **perf.strokeTrace** — per-frame staged latency rows (moves/stroke/
  canvas/ui) with p50/p95 summaries; the measurement instrument our P1
  latency budget should mirror.

## 6. The plugin system (the "插件包" question)

`crates/plugins` + `docs/plugins.md`: WASM (wasmi interpreter, sandboxed:
no host imports/no fs/network/clock/random, 32 MiB module, 512 MiB
memory, 50M fuel + 60 s per call, transactional failure) implementing
**`kind: "filter"` only** — a plugin is a pixel function
(`pc_filter(buf…)`), layered into 4 MiB bands with selection blended by
the host. **v1 plugins cannot paint strokes, register tools, or add
panels** — so "photocraft 的插件包" is NOT a painting surface and NOT
what makes their brush engine agent-driven; that is the control protocol
(§5). Verdict for compo: no plugin system in the paint direction; if a
filter-plugin system ever lands, their manifest/ABI/sandbox design is
the spec to copy.

## 7. Architecture decisions this study forces

### 7.1 One Rust implementation, wasm + native shells (amends P1's parity wording)

photocraft's pixel path is **f32-bit-exact** (`soft_exp` = 6 squarings,
premultiplied division, dithering) — a TS re-implementation can only
approximate it, so a TS+Rust dual-source parity gate for the new engine
would be bounded-delta, not 0-delta. compo already crossed this bridge
once: since R6 the native engine is authoritative and the editor prefers
it (wasm as fallback tier). Decision adopted: **the paint engine is
written once, in Rust (engine-rs); the editor consumes it compiled to
wasm (their crates/paint has a serial wasm path and their CI gates wasm
L0–L5) or via the native sidecar**; the TS `stroke.ts` stays as the
frozen legacy engine for the EXISTING round+hardness semantics only.
Consequence: paint-direction P1's "TS+Rust bit-identical" wording
becomes "one implementation, two shells, parity by construction"; the
parity instruments become (a) their test table re-expressed as compo
tests, (b) the wasm-vs-native bit-identity check (same as today's
deep/timeline parity harnesses).

### 7.2 Two ink models, no silent migration

compo's live `stroke.ts` is density-integration (coverage = 1−exp(−D),
stroke-opacity cap); photocraft/PS is coverage-with-cap
(`nv = c + v·(ceil−c)`). These differ visibly on self-overlap. Rule:
**existing `strokePath` semantics never change** (every corpus case and
probe stays bit-stable); the new brush spec (dynamics, tips, flow, mix)
lands as a second engine whose semantics follow photocraft/PS; format
v13 marks paint records with the engine family. Legacy strokes replay
on the legacy engine; new strokes on the new one.

### 7.3 Seeds + LiveCommit adopted as-is

Seed = param or hash(points, brush); jitter = pure hash(seed, dab
index, stream). Stroke records in the manifest carry the seed, so
human-painted, agent-painted, and replayed strokes are the same object.
The LiveCommit five-tuple match is the editor's preview==commit
mechanism.

### 7.4 Input: browser path first, their tablet crate as the native map

Editor (WebView2/Chromium): `getCoalescedEvents()` + pressure/tilt off
PointerEvents is the P1 pipeline (item 5). The Tauri shell's future
native path maps to their `crates/tablet` findings: WM_POINTER hook for
barrel-button/eraser flags (winit loses them), WinTab 1.4 dual-packet
shape (pressure-only devices must not read garbage pose), per-frame
sample queue with interpolation. Our device matrix must include the
笔杆键/橡皮端 checks their #5364 shows are fragile.

## 8. The porting plan (ticket slicing, dependency order)

Tier 0 precedes everything: **decide 7.1** (one implementation), then
port in this order, each ticket gated by the corresponding row of §3's
test table re-expressed as compo probes (photocraft tests = our
acceptance instruments; measured-PS tables like TIP_SHAPE ship as data):

1. `rng` + `curve` (SplitMix64 streams; Fritsch–Carlson curve) — tiny,
   pure, everything depends on them.
2. `tile` (GrayTile/StoredTile/Mips/PatternImage/fast_floor) — tip
   storage + sampling substrate.
3. `brush` model + `presets` + `procedural` (the BrushSettings tree,
   serde camelCase, 4 groups of builtin procedural brushes) — the
   manifest-side v13 schema drafts from this.
4. `dynamics` (Smoother/PathWalker/DabBuilder/DualBuilder + budgets) —
   items 1–4, 7, 10; this ticket includes strokePath v2 channels
   (`pressure/tiltX/tiltY/rotation/wheel/timeMs`) and the v13 stroke
   record; the editor input pipeline (coalesced events) lands here.
5. `render` coverage (CoverageMap/TipProfile/GeneralTip/budgets/clip) —
   tips + flow/opacity + wet-edges depth + noise + dither.
6. `StrokeRenderer` composite (blend modes via compo's own 27-mode
   table, erase/behind/lock-transparency, selection, per-dab color) +
   live API (composite_live/tail_preview/union passes) — the editor's
   paint layer rides this.
7. `symmetry` (4 mirror modes; radial/mandala specced separately from
   PS/Krita) + `outline` (cursor rings).
8. `mip_cache` + `pattern_cache` (compo may simplify identity-keying).
9. `retouch` two stroke forms + `mixer` (RGB first; CMYK/Lab native
   channels deferred — compo has no native-channel painting target
   today) — items 9, 12 ecosystem.
10. `.abr` import (their `crates/psd/src/abr.rs`): sampled tips first,
    computed tips second, texture/dual descriptors last; verified
    against real brush sets on this machine + CC0 sets.
11. P2/P3 remainder per paint-direction (bucket fill with gap closing,
    lock-alpha, quick mask, color UI, view flip, reference window,
    vector width, perspective grids) — photocraft supplies partial spec
    for some of these (their `paint.bucket`, Quick Mask painting
    BUG-207-5), PS remains the teacher for feel.

Items compo must build WITHOUT their spec (they haven't): radial/
mandala symmetry, timelapse (ours: v12-timeline walk over stroke
records), perspective vanishing-point rulers, HSV color-wheel UI,
floating reference window, vector per-node width, gap-closing bucket.
Their open feel issues (§4) become our quality bar, not our ceiling.

## 9. Instrument strategy

- Their ~100-test `brush_tests.rs` + per-module test files translate
  1:1 into compo's Rust test suite (the ports must pass their
  assertions re-expressed on compo types, starting with
  `the_tip_matches_photoshops_measured_dabs`).
- compo-side additions: wasm-vs-native bit identity; strokePath v2
  probes (fixed synthetic strokes with pressure ramps → probe width/
  flow curves); human-stroke export → replay byte-identity; device
  matrix (Wacom/Huion/XP-Pen on Windows Ink: pressure ramp, tilt,
  barrel button, eraser end, drop-point count under scripted fast
  strokes); staged latency trace (the perf.strokeTrace shape) with a
  first-stamp budget.
- The end-to-end gate stays as paint-direction defines: a real 原画
  task card painted by hand in the editor, then replayed by an agent
  to a bit-identical finish.
