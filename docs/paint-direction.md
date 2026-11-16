# The paint direction — digital painting for 原画/概念设计 (2026-11-14)

[English](paint-direction.md) | [中文](paint-direction.zh-CN.md)

Owner-set direction: a working painter (原画/概念设计) must be able to go
from thumbnail sketch to finished painting inside compo without falling
back to PS/SAI/CSP. This document is the direction charter: the 38-item
requirement list audited against the actual code (every verdict has a
file:line pointer), the reference map (what to take from where), and the
phased route. It extends the [ps-techniques](ps-techniques.md) three-layer
framework and consumes the [Genesis](genesis.md) north-star redefinition
(digital painting, 2026-11-13) as its agent-side half. Priorities are
field-calibrated: the [knight production test](field-knight-paint.md)
(2026-11-16) validated the core chain in real use and promoted its
findings to P0.

**One-line thesis: strokes are data.** compo already renders text and
shapes as *rasterizations of a spec*, and animation as *a function of t*.
Painting joins the same pattern — a stroke is a manifest record, the
pixels are its deterministic rasterization. That single decision solves
the agent items (36–38) by construction and gives the human painter
every data-derived feature (replay, timelapse, part libraries) for free.

## Why this direction, why now

- The [occupation map](occupation-map.md) scores Illustration
  (CG/厚涂/commercial) coverage **2/5** — "the surface lives in brush
  engine depth". That is precisely this direction: a core raise, not a
  corpus task.
- The Genesis north star (2026-11-13) redefined 从无到有 as **digital
  painting** (Loomis construction → grayscale values → plane rendering →
  skin → texture brushes). Stage ①② landed as `faceTemplate`; its
  landing path explicitly needs "texture-brush semantics" (stage ③).
  The human painter's engine and the agent painter's engine are the
  same engine — one investment serves both surfaces, which is the
  standing rule (capability format-first, agent gets it free).
- The [task-corpus](main-line-status.md) direction decision ("PS is the
  teacher, not the target") and the owner-set desktop adoption gate
  (ps-techniques Goal 2 #4: "tactile-breadth work built from the
  friction list artists actually report") both point here: this 38-item
  list IS the friction list.

## Field calibration — the knight production test (2026-11-16)

A real project (roguelike-build) ran an agent painting game-asset details
through pure ops — armor seams, engraving, rivets, edge wear, grain; one
37-op batch. Verdict: **the core painting chain works** (strokePath line
quality, live masks, probe/bisect loop — do not regress). The gaps land
exactly where the audit predicted ("no dynamics channels, no tip shapes,
no stroke data") plus three headless-workflow blockers nobody could see
from the editor side. Each finding now has a route slot; the face-realism
track (Genesis stage ③ / the C5 impasto gate) consumes the same work —
one engine raise serves the game-asset painter, the human painter and the
face pipeline alike.

| Field | What it blocked | Audit | Route slot |
|---|---|---|---|
| F1 no blank paint layer | headless agent must touch the filesystem before painting — breaks ops-only purity | new (workflow) | **P0.1** |
| F2 v13 `brush` spec rejected headless | the newest stroke semantics (stylus channels, replay) unusable from CLI/MCP — exactly the pressure path the master-face line needs | 1, 36–38 | **P0.2** |
| F3 paintProcedural ignores destination alpha | texturing a non-rectangular subject — the highest-frequency texturing move — silently pollutes | 8-adjacent | **P0.3** |
| F4 no image/texture tips | painterly surfaces faked by layered stacking, 3–5× the ops; Genesis stage ③'s texture-brush semantics ARE this | 6 | **P1.3** |
| F5 no flow | glaze/build-up needs N low-opacity strokes (the face render's glaze was hand-rolled per-pixel for lack of this primitive) | 10 | **P1.2** |
| F6 no taper | line-work ends (lash lines, hair strands, blade light) need 3–4× the ops as multi-segment paths | 4 | **P1.2** |
| F7 no preset system | 25+ repeated parameter blocks per 37-op run; consistency by discipline | 11 | **P3.2** |
| F8 strokes × rig frames | strokes-as-data × skeletal animation | 38-adjacent | **P4.2** (or the roguelike integration layer) |
| F9 procedural docs | the `setMaskSource` transparent-subject recipe undocumented | — | **P0.4** |

The PS-master realism bar (the Genesis face track's stated upgrade
direction — pressure soft brushes, texture tips, flow glazing, smudge
blending, taper line quality) and this field report demand the same
raises. P0 exists because of the field report; P1–P3 carry its evidence.

## The audit — 38 items vs the code (2026-11-14)

Legend: ✅ covers the item · 🟡 partial · ❌ missing. Verdicts from a
full-source audit (three parallel sweeps, 2026-11-14); line numbers are
evidence, not narration.

### 一 Pressure & input (the priority block)

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 1 | Pressure → size / opacity / flow, each toggleable with mapping curves | ❌ **pressure → density ONLY** | `addStamp`: `eff = pressure * pressureFor()` multiplies kernel density (`src/paint/stroke.ts:199`); tip diameter fixed at construction (`stroke.ts:146-160`); no mapping curves. Seeded `sizeJitter` changes size per-dab but is op-only, not pressure (`stroke.ts:27-37`, wired only in `src/ops.ts:1832-1840`; the editor constructs `Stroke` without dynamics, `editor/src/tools2d.ts:201`) |
| 2 | Tilt / barrel rotation affecting tip shape & direction | ❌ | `tiltX/tiltY/twist`: zero hits repo-wide (only a Warp Text preset is named "twist") |
| 3 | Velocity dynamics (fast = thinner/lighter) | ❌ | no velocity input anywhere in the stroke path |
| 4 | Auto taper in/out (出锋), adjustable length | ❌ | no taper code |
| 5 | Wacom / Huion / XP-Pen / Windows Ink, low latency, no dropped points | 🟡 | `PointerEvent.pressure` is consumed (`tools2d.ts:203,349`) — the OS ink path (WebView2/Chromium) delivers pressure for all HID tablets by default. But input is per-pointermove with no `getCoalescedEvents`, no `pointerrawupdate`, no rAF batching (repo-wide 0 hits) → fast strokes drop samples; every move synchronously runs a full-stack `recompose()` (`editor/src/document.ts:1739`) → the latency budget is unmeasured. Pen barrel buttons unsupported (`e.buttons` checked only for middle-pan, `editor/src/main.ts:718`). Real-device matrix untested |

### 二 Brush engine

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 6 | Image tips, texture tips, dual brush | ❌ round+hardness only | `TipParams = {diameter, hardness}` (`stroke.ts:16-21`); images stamp only as separate tools (history `src/paint/restore.ts`, pattern `editor/src/pattern-stamp.ts`, clone) |
| 7 | Spacing / scatter / angle jitter / roundness / follow direction | 🟡 | spacing hardwired `SPACING_FRACTION = 0.025` (`stroke.ts:52`); seeded `StrokeDynamics` (size/opacity jitter + seed) exists op-only; scatter / angle jitter / roundness / direction-follow: none |
| 8 | Paper / canvas texture overlay | ❌ | `grain` is a standalone adjustment; no brush-tip or stroke-level texture |
| 9 | Mixer brush: carry color, pick up canvas color, wet edge | 🟡 | smudge drags color through a tip buffer (deposit then re-pick, `src/paint/conv.ts:231-251`); no parameterized mixer (load/flow/wetness), no wet edge (0 hits) |
| 10 | Flow separate from opacity; airbrush accumulation | ❌ | `opacity` is the whole-stroke cap (`stroke.ts:40`); no flow anywhere — note the GUI demo copy *claims* a 流量 slider (`gui/assets/index-qIFK2Day.js:292`) while the options bar binds only size/hardness/opacity/smoothing (`editor/src/main.ts:4777-4780`) — docs oversell code, fix the copy; hold-still lays nothing (no timers, 0 hits) |
| 11 | Preset library (groups/search/favorites) + `.abr` import | ❌ | no preset system, no `.abr` (0 hits in src/, editor/, gui/) |
| 12 | Eraser shares the engine, one-key switch | ✅ | `eraser: boolean` on the same engine (`stroke.ts:41`), E toggles (`tools2d.ts:201`); background-eraser is a separate color-matching kernel (`src/paint/erase.ts`) |

### 三 Line-work feel

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 13 | Stabilizer with adjustable strength + pulled-string mode | 🟡 | a single exponential low-pass on position (`PaintState.smoothing` 0..0.9, default 0.5, `tools2d.ts:31-32,337-342`); no pulled-string mode |
| 14 | Vector line layer: width editable after the fact, nodes, erase-at-intersection | 🟡 | strong path infrastructure (v10 doc paths, booleans, anchor editing, 描边路径) but **no width channel** — strokes are uniform; no per-node width, no intersection erase |
| 15 | Line/curve/ellipse/perspective rulers | 🟡 | shape tools rect/roundrect/ellipse/line exist but Shift angle-snap is skipped for line (`tools2d.ts:899-904`); Bézier pen exists; perspective ruler: none (auto-upright is detection, not a drawing aid) |
| 16 | Symmetry: mirror, multi-axis, radial | ❌ | zero painting-symmetry code |

### 四 Coloring

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 17 | Bucket fill: gap closing, sample-other-layers, expand px | ❌ **no bucket tool at all** | only solid fillFg/fillBg commands (`tools2d.ts:1374-1381`) and magic wand (`selection.ts:141-148`); the contiguity flood kernels in `src/paint/replace.ts` / `erase.ts` are reusable foundations; no gap closing anywhere |
| 18 | Lasso fill (circle → filled) | 🟡 | lasso selection + fill command compose (fill honors the selection mask, `tools2d.ts:833-836`); no one-gesture fill |
| 19 | Lock transparent pixels / clipping masks / reference layers | 🟡 | clipping ✅ (`clipTo`, format v2); lock-transparent ❌ (only whole-layer `locked`); wand samples the composite opt-in, fill does not |
| 20 | HSV wheel/triangle picker, recent colors, palette mixing pad | ❌ UI | the editor uses native `<input type="color">` (`editor/index.html:234-235`); engine-side `swatches` (v12) exists with no editor UI; no recent colors, no mixing pad |
| 21 | Alt-pick during brush, sample current layer or all layers | ✅ (current layer) | Alt = eyedropper with sample ring (`tools2d.ts:172-173`, `main.ts:1114`); Alt on the eyedropper picks BG (`tools2d.ts:672`) |
| 22 | Gradient map, color balance, unifying adjustments | ✅ | `gradient-map` (`src/adjustments.ts:1458`), `color-balance` (:1514), curves/levels/HSL/vibrance all live — 39 adjustment kinds |

### 五 Canvas operations

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 23 | Rotate view + horizontal flip VIEW (check-type), one-key, doc untouched | 🟡 | view rotate ✅ (`r` + rotate tool, view-only, `viewport.ts:25-27`); **view flip ❌** — only document flip exists (`flipCanvas`, `document.ts:1988`) which MUTATES pixels — the check-type刚需 is missing |
| 24 | Smooth pan/zoom; 8K+ canvas, big brushes, no jank | 🟡 | instant cursor-anchored zoom (no easing, fine); tile engine + dirty-tile putImageData (`src/paint/tiles.ts`, `live.ts:62-85`); but per-move full-stack recompose and O(diameter²)-per-stamp cost with proportional spacing → 8K + large brush unproven; GPU twin exists opt-in (`editor/src/gpu-stroke.ts`, default off, CPU authoritative) |
| 25 | Floating reference window, always-on-top, pickable | ❌ | none |
| 26 | Navigator + second view | 🟡 | navigator ✅ (minimap + viewport rect + zoom slider, `navigator.ts:11-16`); second view ❌ (tabs are per-document) |

### 六 Composition & form aids

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 27 | Perspective grids, vanishing-point snapping (1/2/3-point) | ❌ | none |
| 28 | Transform / liquify / puppet warp | ✅ | free transform + four-corner DistortWarp (`tools.ts:81-83`), liquify full tool set (`src/paint/liquify.ts`), ARAP puppet (`src/paint/puppet-mesh.ts` + op), content-aware scale/move/heal |
| 29 | Quick mask + lasso for big color blocks | 🟡 | lasso ✅, brush sizes to 5000px ✅ (`ops.ts` size bound), quick mask ❌ |
| 30 | 3D model/screenshot underlay | ❌ | no 3D code — **proposed deferral**: image import (already exists) covers the screenshot route; in-app 3D dolls conflict with the Genesis boundary (assets are one layer of the pipeline, not the north star) |

### 七 Workflow & compatibility

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 31 | PSD read/write fidelity (layers, blends, masks, clipping) | 🟡 | import strong (223/258 oracle floor, frozen as regression gate); export exists (`src/psd-write.ts` via ag-psd) but image layers export flattened (effects baked), **no real mask channel / clipping written back** — the write half is the gap |
| 32 | PS-compatible customizable shortcuts; tablet keys, radial menu | 🟡 | data-driven keymap + PS defaults + remap dialog (`keymap.ts`, `main.ts:1998-2071`) ✅; pen barrel buttons ❌, radial menu ❌ (command palette instead) |
| 33 | Deep undo, autosave, crash recovery | 🟡 | two-track history depth 100 (`document.ts:88`); 3 s autosave + tab restore (`main.ts:377-395`); no crash journal (crash mid-stroke loses the gesture) |
| 34 | Timelapse recording | ❌ | none — becomes **free** under strokes-as-data (strokes carry t; the timeline walks them) |
| 35 | Action recording & batch | 🟡 | batch/ops-as-data is a compo strength (39 ops, `compo batch`, `.atn` replay); recording human gestures as op/stroke data ❌ (same strokes-as-data unlock) |

### 八 The agent side (compo's own)

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 36 | `strokePath` points carry pressure/tilt/velocity | ❌ | `points: Array<{x, y}>` (`src/ops.ts:213`), `lineTo` without pressure → 1 (`ops.ts:1844`); the editor's 描边路径 hardcodes pressure 1 too (`tools2d.ts:635-637`) |
| 37 | Human strokes export as data, replay bit-identical | ❌ | strokes are not persisted (the editor keeps `{x,y,p}` in memory only for GPU→CPU fallback replay, `tools2d.ts:66`); the deterministic base already exists (density model + seeded hash, identical across engines) |
| 38 | Part-local coordinates, transform-riding replay | ❌ | none — v12 keyframes `along` and shape-layer transforms are the pattern precedents |

**Score: ~8 full · ~14 partial · ~16 missing.** The full-miss cluster is
not random: it is exactly "the brush engine has no dynamics channels, no
tip shapes, and no stroke data". One engine raise covers it.

## The reference map

Local first (both siblings are permissively licensed and already the
project's designated executable specs), external second (spec-only).

### photocraft `crates/paint` — the executable spec for the whole engine

The second reference already contains a complete Photoshop-grade paint
engine, clean-room, Rust, MIT/Apache-2.0 (`crates/paint/src/`):

- `brush.rs` — computed AND sampled tips, TipShape, **Shape Dynamics,
  Scattering, Texture, Dual Brush, Color Dynamics, Transfer, Brush Pose,
  Noise, Wet Edges, Build-up, Smoothing**, Mixer Brush, presets.
- `dynamics.rs` — points→dabs: **pulled-string smoothing (up to 100 px),
  exponential smoothing, distance spacing, speed spacing (~8 ms/dab),
  airbrush build-up with per-segment dab caps**, pixel-grid snapping.
- `render.rs` — dabs→stroke buffer→surface with **Photoshop opacity-vs-
  flow semantics** (our item 10 exactly).
- `StrokePoint {x, y, pressure, tilt_x, tilt_y, rotation}` — **deterministic
  strokes as data** with jitter = hash(stroke seed, dab index) — items
  36–38 solved in the reference's own shape.
- `symmetry.rs`, `presets.rs`, `mixer.rs`, `replace.rs`, `bg_erase.rs`,
  `mip_cache.rs` — the rest of the checklist.
- `procedural.rs` — **seeded value-noise/fbm seamless pattern tiles**
  powering the built-in presets' texture tips (original code, `hash2`
  -seeded, fully deterministic, no bundled brush files): the spec for
  texture-tip pattern sources — and, by the same determinism pattern,
  for the Genesis face line's stage-③ pore-texture tiles.
- `crates/psd/src/abr.rs` — **.abr read AND write**: v1/v2 computed
  (diameter/hardness/angle/roundness/spacing) + sampled tips (8/16-bit,
  RLE), v6–v10 sections (`samp`/`patt`/`desc`/`phry`); texture/dual-brush
  descriptors surface as raw Descriptors, not yet typed — that parsing is
  incremental work on top.
- `crates/tablet/` — wintab / AppKit / X11-XI stylus sources (the Tauri
  shell's future native input path).
- `docs/control-protocol.md` — `ui.pointer {events:[{kind, x, y,
  pressure?, tiltX?, tiltY?, rotation?}]}`: the agent-drives-the-pen
  protocol, with the timeout-idempotency semantics compo's opId replay
  already mirrors.

Synced to 2026-11-15: the churn since the audit is PSD/CMS/IO
infrastructure — the paint engine itself is unchanged, so the audit's
verdicts stand.

Per the standing rule, photocraft is read as a *spec, never a
dependency* — but it is the spec: port feature-by-feature into
`src/paint/` (TS) + `engine-rs/src/` (Rust mirror) with the parity gate,
verifying each behavior against real PS files/brushes, not against
photocraft's output alone.

### Compositor-ref (the primary reference, Swift/AppKit) — what to take

Synced to **v1.6.7** (2026-11-16). `Compositor/Document/BrushStroke.swift`
(1225 lines): spacing with a carried `distanceToNext` remainder across
events, tip blit limits (≤160 px stamps pre-rendered; `gridTip` ≤3000 px
for 1:1 blitting; radial fallback above), per-dab `pressures[]`,
stroke-opacity coverage cap, GPU segment streaming with per-end dynamics.
Also `penPressure(event)` tablet plumbing, `PatchPixels.c` (multi-scale
PatchMatch fill — already ported into compo as patchfill) and
`GuidedMatte.swift` (guided filter — reusable to smooth pressure-derived
coverage). New since the audit:

- **Anti-alias off = pencil mode** (v1.6.7, `antialiased` on
  BrushSettings): AA-off bypasses the pre-rendered `gridTip`/`stamp` tip
  fast paths (they require `antialiased`) and draws with
  `setShouldAntialias(false)` — hard pixel edges for paint AND erase
  (`PencilTests.swift` is the behavior spec). A toggle on the tip model,
  not a separate tool; the crisp-pixel case the knight (game-asset)
  painter works in daily.
- **The smoothing slider is a pulled-string stabilizer**
  (`BrushStroke.swift:313`): the stroke is first drawn as a provisional
  straight tail — it never trails the cursor — and the string then pulls
  it taut. That UX detail, not just the filter, is the spec for item
  13's pulled-string mode.

### External (spec-only, license-aware)

- **libmypaint (ISC license)** — the stamping model: radius from
  pressure inputs, dabs-per-radius spacing (log-space), smudge, speed
  and tilt inputs, pigment/spectral color mixing for the watercolor
  feel. ISC permits porting the math; brush definitions (.myb) are CC0.
- **Krita** — the dynamics *UX* pattern: sensor→curve editors (each
  channel on/off + a mapping curve — exactly the owner's item 1), the
  stabilizer's two modes (weighted smoothing vs pulled string), paintop
  pluggable engines.
- **Inkscape PowerStroke LPE** — variable-width vector strokes with
  draggable per-node width handles, non-destructive: the shape of item
  14 on top of compo's existing path layer.
- **One Euro Filter** (author-official implementations) — adaptive
  smoothing (strong when slow, weak when fast): the low-latency
  stabilizer; plus the web `stroke-stabilizer` library as a browser-side
  pulled-string reference.
- **W3C PointerEvents** — `getCoalescedEvents()` (recovers every
  hardware sample incl. pressure/tiltX/tiltY/twist between frames),
  `pointerrawupdate` (Chromium high-rate path), `getPredictedEvents()`
  (predictive rendering): the complete browser input toolbox; WebView2
  (the Tauri shell) inherits all of it via Chromium.

## The route (five phases, each gated)

Standing constraints honored throughout: CPU-complete and CPU-authoritative
(owner policy 2026-11-03; GPU only accelerates), format-first (agent gets
it free), every core raise ships its UI affordance, TS+Rust parity gate
on every engine change, bilingual docs in the same commit.

### P0 — the field blockers (2026-11-16, from the knight production test) — LANDED

All four shipped same-day under `test/paint-p0.test.ts` (blank paint
layer, native forwarding byte-identical to `apply`, alpha-preserve
procedural grain, the recipe in the manual). Small, sharp, days-not-weeks;
they unblock the roguelike project's production line immediately and
de-risk P1's surface. Fix sketches come from the field report itself.

1. **Blank paint layer** (F1): `addLayer` accepts an image layer with no
   `imageFile`/`imageSource` — a lazy tiled raster materializes on first
   stroke (pixels stay the rasterization; nothing persists until
   painted). The agent path is `{op:'addLayer', layer:{id, kind:'image'}}`
   alone.
2. **Native-engine forwarding** (F2): CLI/MCP `strokePath` carrying a v13
   `brush` spec detects the native engine and forwards automatically
   (parity gate applies); without the engine present, the error carries
   the one-liner to switch. The TS side validates the spec either way —
   silent fallback to legacy fields is a bug, not a path.
3. **Alpha-preserving procedural texture** (F3): `paintProcedural` gains
   `alpha: 'preserve' | 'overwrite'` (default preserve: procedural
   pixels land only inside the target's existing alpha); the
   `setMaskSource` recipe is documented in the op comment as the
   explicit-mask alternative.
4. **The transparent-subject recipe in docs** (F9): paintProcedural /
   definePattern / stamp(pattern) op comments carry the three-line
   grain → mask → blend workflow; the manual gains the headless-painting
   section.
   Acceptance: the knight pilot's 37-op batch replays with zero
   filesystem writes outside the project dir; v13 brush specs accepted
   via the native engine; grain lands only on the armor; probe points
   stable.

### P1 — the stroke engine core + strokes-as-data (v13)

The unblocking raise; items 1–5, 7, 10, 36–38 and the substrate for
34/35 — now with production evidence: the knight run hit F2 (spec
rejected headless), F4 (no tips), F5 (no flow), F6 (no taper) in a
single 37-op batch, and the Genesis master-face line's pressure path is
blocked by the same F2.

1. **Input pipeline**: coalesced-event consumption + a stroke input
   buffer decoupled from rAF; paint layer composited from its own dirty
   tiles only (kill the per-move full-stack recompose); measure and
   budget first-stamp latency (<50 ms target on the dev machine).
   Device matrix gate: Wacom + Huion + XP-Pen on Windows Ink, drop-point
   count under a scripted fast-stroke harness = 0.
2. **Dynamics channels**: pressure / velocity / tilt / (rotation) →
   size / flow / opacity, each independently toggleable with an
   editable mapping curve (Krita's sensor→curve UX; photocraft's
   `dynamics.rs` as the math spec). Taper in/out with adjustable length
   (item 4). Flow vs opacity per PS semantics + airbrush build-up
   (photocraft `render.rs`).
3. **Tip model v2**: image tips + texture tips + dual brush; spacing /
   scatter / angle jitter / roundness / follow-direction as stamp
   parameters; spacing becomes a parameter (photocraft/Compositor
   remainder-carry; libmypaint log-space spacing for large tips).
   Genesis stage ③ (the face line's skin-texture semantics) consumes
   this directly — F4's "3–5× fake-pile" is the same tax the face
   render paid in per-pixel code.
4. **Strokes as manifest data (format v13)**: paint layers carry a
   `strokes` record (points with `pressure/tiltX/tiltY/rotation/dt`,
   brush spec by id); pixels remain the rasterization (the text-layer
   pattern). `strokePath` gains the same optional per-point channels —
   backward compatible (bare `{x,y}` = pressure 1). IEEE-f64 walk only,
   TS/Rust bit-identical, so human strokes replay bit-identically in
   both engines (items 36–38 by construction).
5. **Editor**: options bar gains the dynamics section (toggles + curve
   editor); stroke export = `compo export-strokes` / a save-field (item
   37's human→data bridge).
   Acceptance: fixed synthetic strokes (linear pressure ramps) probe-
   measured for width/flow curves; replay parity 0-delta TS↔Rust; a
   recorded human stroke replays pixel-identical.
   Headless gates LANDED (test/paint-p1.test.ts, 10 probes): pressure→size,
   fade taper, flow accumulation, the whole-stroke opacity cap, seeded
   scattering, pencil AA-off, texture-tip grain, wet-edge rims, color
   dynamics, and strokes-as-data replay (setStrokes/addStrokes
   re-materialize the layer PNG through the shared v2 core — the records
   are the spec, the PNG their rasterization). The engine-side semantics
   (mapping curves, tilt, airbrush build-up, dual brush, mixer) were
   already native (engine-rs/src/paint/brush.rs — the T-series port);
   the TS forwarder exercises them via the one shared core.

### P2 — line feel & coloring (the SAI/CSP block) — LANDED (the T-series port)

Items 13–21, 23, 25 shipped 2026-11-14..16: pulled-string + One-Euro
smoothing (the v2 engine smooths inside its walk — `BrushStroke`'s
provisional-straight-tail UX), symmetry (mirror/multi-axis/radial + the
editor overlay), PowerStroke-style vector width (`paintPowerStroke`),
perspective assistants with vanishing-point snap, bucket fill v2
(tolerance + gap closing + expand), lock-transparent, HSV wheel picker,
view horizontal flip (document untouched), the floating reference window
(T15). The editor's stroke input consumes coalesced events (P1.1).

1. Stabilizer upgrade: three modes (raw / exponential / pulled-string
   with length) + One-Euro adaptive option; 拉线 mode.
2. Symmetry: mirror (L/R), multi-axis, radial (port photocraft
   `symmetry.rs` semantics; editor overlay + engine stamp mirroring).
3. Vector width: PowerStroke-style per-node width on shape layers
   (Inkscape LPE as the UX spec; engine splats the variable-width
   ribbon through the existing pathfill coverage kernel) + erase-at-
   intersection; Shift angle-snap for the line tool.
4. Perspective assistants: 1/2/3-point grids with vanishing-point snap
   (overlay + optional stroke snapping; agent op `setPerspectiveGrid`
   so agents get the same scaffold).
5. Fill v2: a real bucket tool (tolerance + gap closing + sample:
   layer/composite + expand px, reusing the contiguity flood kernels);
   one-gesture lasso fill; lock-transparent-pixels; quick mask.
6. Color UX: HSV wheel/triangle picker, recent colors, palette pad on
   the v12 swatches engine surface; view horizontal flip (viewport
   mirror, document untouched).
7. Reference window: floating always-on-top image panel with eyedropper
   passthrough.
   Acceptance: stabilizer residual-amplitude probe on synthetic tremor
   input; symmetry probe (radial N=6 stamp lands 6 rotated dabs); fill
   gap-closing probe on a gapped outline fixture.

### P3 — texture & finish (the Painter/厚涂 block) — LANDED except the perf program

Items 8, 9, 11, 31, 33, 34 shipped in the T-series: mixer brush
parameterization on the smudge tip-buffer (T17), wet edges, canvas-grain
stroke texture, the preset system + `.abr` import (`src/abr.ts`), PSD
write round 2 (real mask channels, T20), the crash journal (T21), and —
this round — **timelapse** (`render --timelapse <layerId>`: the composite
after each stroke record, GIF/APNG; `src/timelapse.ts`). The perf program
is measured, not guessed: 8K canvas + 300px brush = 0.8 s headless
(`scripts/perf-budget.mts`; the cost is the 8K PNG encode, not the
engine); the interactive first-stamp budget rides the GPU twin and the
device matrix.

1. Mixer brush parameterization (load/flow/wetness/clean) on the smudge
   tip-buffer base (photocraft `mixer.rs` + libmypaint smudge as specs);
   wet edges; canvas-grain stroke texture (`paintProcedural` grain
   becomes a brush-level texture channel). The Genesis face line's
   remaining craft gap (soft blending toward the PS-master skin bar) and
   the C5 impasto taste gate consume this item.
2. Preset library UI (groups/search/favorites) + `.abr` import
   (photocraft `abr.rs` as spec: sampled tips first — the 90% case —
   computed tips second; texture/dual descriptors later). Bundled starter
   set + CC0 libmypaint brush definitions.
3. Performance program: 8K canvas + 300 px brush budget on the dev
   machine (mip-cached tips per photocraft `mip_cache.rs`, spacing in
   log space, scalloping correction, recompose elimination); GPU path
   stays opt-in acceleration with the CPU as authority.
4. PSD write fidelity round 2: raster masks + clipping chains written
   as real PSD mask channels (ag-psd writer), gated by a re-save
   verdict on the corpus.
5. Timelapse: strokes carry t → walk the stroke list into a GIF/APNG
   via the existing v12 timeline machinery; crash journal for
   mid-gesture recovery.
   Acceptance: a 厚涂 pass on the Genesis head render (stage ③'s
   texture-brush semantics — the two programs share this gate); PSD
   re-save verdict ≥ current floor.

### P4 — the agent deepening — P4.1 LANDED; P4.2 deferred by design; P4.3 is the face work

1. **MCP pen-driving LANDED** (T22): `compo_stroke` — points carry the
   stylus channels through the op pipeline with opId replay semantics;
   the stroke-library ops (`addStrokes`/`setStrokes`/`exportStrokes`)
   are live, and since P1.4 the records re-materialize headless.
2. **Part-local stroke coordinates riding layer transforms** — largely
   free in the v13 design (records are layer-local; the PNG rasterizes
   under the layer transform), the cross-part replay normalization is a
   roguelike-integration-layer increment, deferred there with the field
   report's F8.
3. **Genesis stage ③–④**: the face line's skin-texture semantics as
   brush presets + the parametric-pipeline end state — THE remaining
   work. First blood drawn this round: `scripts/genesis-face-paint-v2.ts`
   paints the measured construction as 17 pressure-tapered v2 strokes
   through the forwarder (442 ms; strokes-as-data records in the
   manifest), the overlay over the real photo verifies alignment — the
   per-photo geometry deltas it surfaces (the arch, eye size, jaw width)
   are the next measured-correction list.

**Explicitly deferred (owner-visible, not forgotten):** in-app 3D
underlay (30) — image import + external Blender renders cover the route,
and it sits outside the deterministic-creation thesis; second view (26),
radial menu (32) — cheap wins slotted wherever a corpus task demands
them; pen-barrel-button remapping lands with P1's input work if the
device matrix shows demand.

## Instrument discipline (every gate probe-verifiable)

Consistent with the corpus program's rules: stable probe points across
iterations; synthetic ground-truth inputs (ramp pressure, sinusoidal
tremor, gapped outlines) so each instrument has an exact expected value;
TS↔Rust pixel-hash 0-delta as the standing parity gate; human strokes
export → replay → byte-identical raster as the strokes-as-data gate;
the first end-to-end acceptance is a real 原画 task card (line → flat →
render → finish) run in the editor by a human hand, with the agent
replaying the same strokes to a bit-identical finish.
