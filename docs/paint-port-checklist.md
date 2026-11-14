# The paint-port checklist — the cross-session ticket ledger

[English](paint-port-checklist.md) | [中文](paint-port-checklist.zh-CN.md)

The working ledger for executing the paint program (dev-plan Track B).
Every session — human or agent — reads this file plus the latest `git
log`, picks the first OPEN ticket, executes it under the contract below,
and updates this table in the same commit. Sources of truth: the
[porting study](photocraft-paint-study.md) (what to port, from where,
file:line), the [paint direction](paint-direction.md) (the 38-item
requirements), the [dev plan](dev-plan-2026-11-14.md) (phases, gates,
decisions).

## Execution contract (every ticket, no exceptions)

1. **State discovery first**: `git log --oneline -8` + this table. Never
   assume another ticket's state.
2. **Read the spec file** in `../photocraft-ref/crates/paint/src/` (or
   `crates/psd/src/abr.rs` for .abr) before writing a line. Port
   faithfully — formulas, constants, defaults, measured tables (keep
   their provenance comments). No Cargo dependency on photocraft; no
   blind paraphrase.
3. **Port the mapped test rows** from the spec's test files as Rust
   `#[cfg(test)]` tests re-expressed on compo types, plus the extra
   probes the study names. `cargo test` green (new + old) is the per-
   ticket gate. TypeScript must stay green too when the ticket touches
   shared surfaces (`npm run typecheck`, `npm test`).
   **Run the tests as their own step and confirm 0 failed BEFORE
   staging the commit** — never chain tests and commit in one shell
   pipeline (the pipe swallows the exit code; T5's first commit landed
   with a red probe that needed a fixup, 2026-11-14).
4. **Commit per ticket** with the repo's detailed-message style:
   ticket id, what landed, test counts, and any spec deviation WITH its
   reason. No push — local commits only.
5. **Update this table** (status + evidence) in the same commit, both
   language versions.
6. **Never**: change legacy `src/paint/stroke.ts` / `engine-rs/src/stroke.rs`
   semantics (D2); hand-edit `manifest.json` (ops only, AGENTS.md);
   introduce GPU prerequisites (CPU-complete always); ship an engine
   raise without its UI affordance or an agent-only label; leave tests
   red; touch `materials/` or the corpus pin.
7. **Done condition** (the automation's stop): T22 + T23 CLOSED, every
   row accounted for (CLOSED or DEFERRED with owner visibility), the
   dev plan's headline gate passed (a real 原画 card painted by hand is
   impossible unattended — instead: the agent-replay half must be
   demonstrable and the human-gate items listed as `owner gate pending`),
   ledgers updated (ROADMAP entry + main-line-status). Then stop and
   report.

## Tickets

| # | Ticket | Contents | Gate (instruments) | Status | Evidence |
|---|---|---|---|---|---|
| T0 | D1 re-confirm against the engine-rs shape | single crate, flat modules, serde/serde_json present; the `paint/` module dir is the home (psd/ precedent) | decision note in mod.rs | **CLOSED 2026-11-14** | paint/mod.rs header |
| T1 | `rng` + `curve` | SplitMix64 rand01/rand_signed/hash2/streams/seed_from_bytes/DUAL_SEED_XOR; Fritsch–Carlson ResponseCurve (sanitize, monotone, eval, serde) | 6 tests: determinism/uniformity, stream independence, hash2 stability, seed spread, curve monotone+roundtrip, flat-step shapes | **CLOSED 2026-11-14** | engine-rs/src/paint/{rng,curve}.rs |
| T2 | `tile` | GrayTile (u16, base64 serde), StoredTile (key/preview/full, degraded read), Mips pyramid + level_for + sample_clamped, PatternImage + bilinear wrap (bit-stable slow paths), fast_floor; serde gained the `rc` feature for `Arc<GrayTile>` fields (as the spec builds) | spec tile.rs inline rows re-expressed: floor equivalence (±4000 fractions + edges), wrap bit-identity (6 sizes × hostile coords), clone-share, base64 round-trip + invalid forms, tile serde round-trip + float form + overflow rejection, preview determinism/8-bit levels/bad tiles, stored-tile key equality + full-hidden serde, mips average + level_for + clamped sampling (u16-granularity tolerance) | **CLOSED 2026-11-14** | engine-rs/src/paint/tile.rs (10 tests green; the clone-through-BrushSettings and Stored-as-TipShape serde rows ride with T3) |
| T3 | `brush` model + `presets` + `procedural` tips | BrushSettings full tree (Tip, ShapeDynamics, Scattering, Texture/MaskMode/Pattern, DualBrush, ColorDynamics, Transfer, Pose+PoseWire, Smoothing, locks, MixerSettings; serde camelCase defaults; bounded_for_render; picked_over; resize_with_dual_brush); 4-group presets; procedural tip/pattern generators + guards; BlendMode wrapper rides compo's own manifest vocabulary (blend::parse) | bounded/NaN rows, preset round-trip + picked_over locks, procedural determinism/seamlessness/tip-ink rows | **CLOSED 2026-11-14** | engine-rs/src/paint/{brush,mixer,presets,procedural}.rs — 16 tests green, crate total 32/0: brush-model rows (spec defaults #11809/#11886, partial-JSON-on-defaults, bounded/NaN incl. infinite-size-floor + infinity-rides-clamps, dual-ratio #4809, measured Texture.level #3340, PoseWire legacy migration, picked_over locks/tool-state/protect-texture, preset captures, Stored-as-Sampled serde both types, blend vocabulary + rejection, clone-shares-tip #4534); presets rows (38 builtins in 4 panel-order contiguous groups, ≥6 per group, unique names, case-insensitive find, per-preset JSON round-trip incl. base64 sampled tips); procedural rows (absurd primitive counts stay cheap via MAX_PRIMITIVES 4096 + MAX_TIP_WORK 2²⁷, patterns seamless/in-range/deterministic + noise seam <0.08, all 9 tips have paint, corner 0). Five of my own probe rows were first written against wrong expectations and corrected to the spec's semantics — recorded on the T3a evidence |
| T4 | `dynamics` | Smoother (pulled string ≤100px, exponential 16ms sub-step catch-up, catch-up-on-end, adjust-for-zoom, pose-travels-with-position), Pose overrides, PathWalker (distance/speed/airbrush/pixel-grid+bridge), DabBuilder (full sensor→parameter map incl. Tilt Scale/Brush Projection/dynamic_color HSV), DualBuilder, step budgets | streaming chunking-invariance; fade ramps; tilt/rotation drive; seed determinism; budget caps; airbrush rate rows (2-dab click, 10/s default)  | **CLOSED 2026-11-14** | engine-rs/src/paint/dynamics.rs (8 tests green, crate 40/0: walker budgets — one far segment bounded at 2^20 with carry-over, total cap 2^21, speed-spacing absurd-timestamp stop; streaming chunking-invariance across 6 brush variants x chunks {1,7,1000} vs the buffered walk incl. dual dabs; NaN opacity/flow/hardness/spacing paint as the defaults and stay finite after bounding, finite out-of-range untouched; poisoned non-finite points never reach a smoothed stroke; a 2M-step pixel-grid segment streams). grid_center/grid_square live here (pure grid_cell helpers; the spec places them in render.rs — placement noted, formulas verbatim) |
| T5 | `render` coverage | CoverageMap 64×64 f32 tiles + dirty set; accumulate `nv = c + v·(ceil−c)` + premultiplied local-channel color; TipProfile soft_exp + measured TIP_SHAPE table; GeneralTip (round fast path, rotated ellipse, sampled mip + per-row spans, subpixel 4×4, noise, aliased grid, wet depth out-param); area budget 2³¹ + clip + skip-not-abort | frozen scalar reference-oracle rows; coverage-vs-dense oracle; budget rows (clip bit-identity, dual independent debit); TIP_SHAPE measured-dab row | **CLOSED 2026-11-14 (coverage side complete; composite landed with T6, caches at T8, footprint at T9)** (measured TIP_SHAPE table + TipProfile/soft_exp + tip_shape/tip_reach/half_coverage_radius/dab_coverage + the stroke-level `dabs()`/`smooth()` entries; 5 tests green, crate 45/0: dab spacing ~101@1px + 11@full-spacing, coverage profile rows, measured-table interpolation rows incl. hardness-0 pure Gaussian + hardness-1 edge guard + small-tip quarter-pixel edge + reach/half-contour consistency, pressure-changes-size, smoothing-keeps-endpoints). REMAINS: StrokeRenderer composite+live (needs the compo surface/format abstraction), mip/pattern caches (T8), footprint (T9). SLICE 2 LANDED 2026-11-14: CoverageMap (64×64 f32 tiles, packed keys, accumulate c←c+v·(ceil−c) + premultiplied per-dab colour + wet depth max, dirty set, union_max, finished_subset), DabValues, BrushContext (direct mips — LRU at T8 —, baked procedural texture, texture_at bilinear wrap), dab_rect + sampled_extent, mask_combine + texture_combine (PS-measured #3340 modes incl. Height 1/255 stepping + HEIGHT_REACH 12), wet_factor, dither8, budget admit + MAX_STROKE_DAB_AREA 2^31 + with_clip + with_dab_area_budget, StrokeRenderer push/finish/raster_pending/coverage_at/in/dense/touches/mark_dirty/take_dirty_rect/tail_preview/tail_dabs/record_dabs, rasterize_round + RoundTip, GeneralTip (sampled_run affine row-span + to_tip projection/rotation/flip + block/ small 4×4 subpixel / computed / mip branches + noise + per-tip texture + wet), Rect added to paint::mod. 20 tests green (crate 65/0): dense-pixel oracle + serial-path bit-identity across 6 hostile dab rect shapes incl. negative tiles + zero-only-tile skip, packed key round-trip ±i32::MAX, sparse footprint allocates only nonzero tiles, texture_at bilinear-vs-texel at scale 4, clip rows (far-dab skip bit-identical inside clip, straddling dab painted in full, 500px/1%/2e6px stays cheap, budget stops-but-counts + no growth after refusal, dual charged apart + chunking-invariance, everyday strokes <25% budget), frozen-scalar oracle rows (computed tips ×7 hardness ×7 radius ×4 roundness ×5 alpha bit-identical, circles ignore rotation, ellipses+projection, corner dabs keep off-canvas coverage, feature dab matrix + non-finite alpha/angle/radius/roundness/hardness, pixel/float boundaries incl. 2^24, cached-profile public-coverage boundaries, empty rects + NaN dabs survive). DEVIATIONS (behavior-neutral, recorded): serial-only until T19 (spec pins serial==parallel bits; its two parallel-oracle rows re-land then), direct mips/baked patterns until T8 (spec pins cached==uncached bits), std HashMap (all consumers sort/drain/aggregate) | — |
| T6 | `StrokeRenderer` composite + live | per-dirty-tile composite (stroke masks: dual mask_combine, texture_combine PS-measured modes, wet_factor; selection ×, dissolve hash, erase/behind/lock-transparency, per-dab color ÷coverage, dither8, blend via engine-rs blend.rs 27-mode table); live API (push/finish, composite_live damage+tail, tail_preview, union_max passes) | composite rows across depths/modes; live==finish bit-identity; union overlap single-opacity row; parallel==serial | **CORE CLOSED 2026-11-14 — the RGBA8 composite half landed; the spec brush_tests table (~100 rows) is absorbed row-by-row into later tickets** | engine-rs/src/paint/{render.rs composite half, surface.rs, blend32.rs} + render/composite_tests.rs (13 tests, crate 78/0): Surface RGBA8 (read/write regions clamp past the bounds — the paint plane extends beyond the document; house ties_even_u8 quantisation), GraySelection, blend32 (compo's 27 modes in f32 straight-RGBA: W3C separable table + PS SoftLight #8804 + non-separable set-lum/clip-color + composite/composite_atop), over_rgba (#5783 atop), composite (per-dirty-tile, stroke masks, dissolve = hash2 < k, erase, behind, lock-transparency, per-dab colour ÷coverage, BATCH 256 + RegionPool, dither8 unless aliased), composite_live (tail redraw vs pre-copy), composite_union/_many/_live + UnionLive, render_stroke(_clipped)/apply_stroke; test rows: solid line, opacity cap on overlap, selection limits, eraser, lock-transparency ×2, non-Normal over opaque, RGBA8 white stroke, aliased partial opacity = one flat colour (no dither grain), per-dab colour hues differ across the stroke, wet edges dim the interior vs the same stroke dry, apply_stroke == render_stroke. The spec's multi-depth composite rows are DEFERRED (compo has no multi-depth paint target — dev-plan §5); the serial-only and no-cache deviations carry from T5 | — |
| T7 | `symmetry` + `outline` | 4 mirror modes (pose-preserving passes, Dual=3, axis clip); cursor tip outlines (50% contour, marching squares over sampled tips) | symmetry rows; outline rows | OPEN | — |
| T8 | `mip_cache` + `pattern_cache` | process-level LRUs (byte+entry caps, identity keying, poisoned-lock recovery); pattern key covers levels | cache rows (reuse/invalidation/LRU/bit-identical cached-vs-not) | OPEN | — |
| T9 | `retouch` + `mixer` (RGB-first) | two stroke forms (accumulate-then-composite / sequential-dab + mix_back premultiplied); smudge carry buffer + finger paint + blend-mode smudge; mixer reservoir/pickup/wet/mix/load + spatial load + depletion | smudge rows (no-black-edge #207, carry, mode); mixer rows (dry brush, pickup drag, empty-layer click, Flow 50=half); budget refusals | OPEN | — |
| T10 | op surface + **format v13 (strokes-as-data)** | strokePath v2 native (points carry pressure/tiltX/tiltY/rotation/wheel/timeMs; brush-spec deep-merge; seed protocol; LiveCommit semantics headless), legacy-engine loud refusal in TS ops.ts for dynamics specs; paint layers carry `strokes` records (format version bump + docs/format.md both languages + loader validation + human strokes exportable) | op probes (fixed synthetic strokes → probe width/flow); replay bit-identity across chunkings; TS refusal message test; format docs review | OPEN | — |
| T11 | editor wasm shell | build `paint/` to wasm (serial path), worker integration, live stroke: feed points → dirty tiles → putImageData; kill the per-move full-stack recompose | wasm/native bit-identity 0-delta harness; first-stamp latency ≤ budget (measure first, then gate); parity corpora bit-stable | OPEN | — |
| T12 | editor dynamics UI + stroke export | options bar per-channel toggles + curve editors (pressure/velocity/tilt → size/flow/opacity), taper, tip picker (image/texture/dual), spacing/scatter/roundness/direction, flow field (GUI copy fix rides here), presets starter panel; stroke export (item 37 human→data) | every engine field reachable by hand (affordance rule); device matrix: Wacom/Huion/XP-Pen × Windows Ink, scripted fast strokes = 0 dropped points | OPEN | — |
| T13 | P2 batch A | stabilizer UI modes (raw/exponential/pulled-string + One-Euro option), symmetry UI overlay + op, **view flip** (viewport mirror, doc untouched — Track D pull-forward), perspective assistants 1/2/3-point + snap + op | stabilizer residual probe (synthetic tremor); symmetry probe radial N when radial lands; flip = doc-bytes-unchanged probe; grid snap probe | OPEN | — |
| T14 | P2 batch B | bucket tool (tolerance, gap closing, sampling layer/composite, expand px), lasso one-gesture fill, lock-alpha, quick mask | gap fixture probe; fill-vs-selection probe; lock-alpha probe; quick-mask painting probe | OPEN | — |
| T15 | P2 batch C | HSV wheel/triangle picker, recent colors, palette pad over v12 swatches, floating reference window (always-on-top, eyedropper) | picker round-trip probes; reference pick probe | OPEN | — |
| T16 | vector width | PowerStroke per-node width on shape layers (Inkscape LPE as UX spec; splat through the pathfill coverage kernel), erase-at-intersection, line-tool angle snap | width-handle probe; intersection-erase probe; snap probe | OPEN | — |
| T17 | P3 batch A | mixer brush UI (load/clean/wet/mix/flow), wet-edges control, canvas-grain texture channel per stroke | mixer state round-trip; texture-modulation probe | OPEN | — |
| T18 | P3 batch B | preset library UI (groups/search/favorites) + `.abr` import (sampled tips → computed → texture/dual descriptors) | this machine's real PS brush sets parse; CC0 sets; tip renders; round-trip where the writer lands | OPEN | — |
| T19 | perf program | mip-cached tips, log-space spacing option, scalloping correction, 8K+300px budget (measured target set when T11 lands) | budget met on the dev machine; GPU path stays opt-in; parity corpora 0-delta | OPEN | — |
| T20 | PSD write round 2 | real mask channels + clipping chains written back (ag-psd writer) | corpus re-save verdict ≥223 + new mask/clip rows green | OPEN | — |
| T21 | P3 session | timelapse (v12-timeline walk over stroke records → GIF/APNG), crash journal (mid-gesture recovery) | timelapse deterministic; journal restores gesture | OPEN | — |
| T22 | P4 agent | MCP pen-driving (ui.pointer semantics on compo's opId model), stroke-library ops (addStrokes/exportStrokes), part-local coordinates riding transforms | agent replays a stroke set bit-identically; part-local replay rides transforms exactly | OPEN | — |
| T23 | Genesis ③④ | skin ramps + texture-brush presets (stage ③), parametric people (stage ④) — shares the brush surface | the 厚涂 pass on the Genesis head render (shared gate with dev-plan C5) | OPEN | — |
| — | DEFERRED (owner-visible) | in-app 3D underlay, radial/mandala symmetry (spec from PS/Krita when opened), radial menu, second view, CMYK/Lab native-channel painting, WASM filter plugins | — | DEFERRED | dev-plan §5 |

## Verification conventions

- Probe points stable across iterations; synthetic ground-truth inputs
  (linear pressure ramps, sinusoidal tremor, gapped outlines) so every
  instrument has an exact expected value.
- The 38-item scorecard in paint-direction §audit is re-scored at the
  end of each dev-plan phase boundary (after T12 → C3 items; after
  T16/T15 → C4 items; after T18–T21 → C5 items; after T22/T23 → C6).
- Their open feel issues (study §4) are the quality bar, not the
  ceiling: ported tickets pass their tests AND our instruments.
