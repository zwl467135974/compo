# ISSUES — the problems ledger 问题台账 (2026-11-11)

**The autonomous-run protocol 只记录不修**: the scheduled corpus runs
RECORD every problem they surface here and keep moving — no repair
rounds during autonomous runs. The owner (or a later dedicated round)
works this queue. Deliverable-iteration on the CURRENT task card is the
task itself and proceeds as normal; anything systemic gets logged and
the run moves on. A task card a defect pins dead is marked
`BLOCKED (issue #N)` in its direction's PROGRESS.md and the run advances
to the next task that CAN proceed.

自主续跑协议：跑出来的问题按类记录在本台账，记录完继续推进，不展开
修复轮；交付物本身的迭代照常。被缺陷钉死的任务卡在其方向的
PROGRESS.md 标 `BLOCKED (issue #N)`，跳到下一个能推进的任务。

## Entry format 条目格式

`- #N [class] date · direction/task · one-line symptom · evidence path(s) · (status)`

Classes 分类:
- `software` — an engine/CLI/instrument defect (compo's fault)
- `skill` — a craft outcome defect (my execution's fault, not the engine's)
- `engine-finding` — a verified engine behavior/convention worth a Track B
  queue row (also add one line to docs/main-line-status.md's Track B section)
- `material` — a source-asset problem (license, quality, mismatch)

Status: `open` (default) → `fixed <date> <commit>` when a later round
closes it → `wontfix <reason>` by owner decision only.

## Entries 条目

- #1 [material] 2026-11-11 · campaign-pages/T02 · chinaz coupon template
  PSD is fake-layered — 393 real-named layer records all carry 0-area
  rects, pixels only in the flattened composite (element extraction must
  segment geometrically; the layer tree is still the honest vocabulary
  source) · evidence: materials/tutorial/web/zpsd1179.psd,
  T02-couponstrip/tools/segment-elements.mjs (the workaround) · open
- #2 [material] 2026-11-11 · campaign-pages/T02 · the segmented element
  set carries one decorative chain-blob (balloon/curtain/gift columns
  join via crossing strings at gap≤3) — kept whole as elements/coupon-02.png,
  the 6 ticket/marquee styles + gold-pouch column extract clean ·
  evidence: materials/tutorial/web/elements/MANIFEST.json · open
- #3 [engine-finding] 2026-11-11 · campaign-pages/T02 · compo's layer
  drop-shadow paints the alpha complement within the layer's padded
  raster: a notched silhouette's holes FILL with shadow (the notch reads
  shadow, not the page field — physically consistent PS occlusion: through
  the hole you see what's behind the layer). Not a defect — but flat
  notched modules (the coupon-strip convention) must stay unshadowed or
  split the notch onto a separate layer; the run-1 probes nailed it
  (notch (62,0,0) = the shadow color) · evidence:
  T02-couponstrip/runs/RECORDS.md run 1 · open (convention note for the
  Track B effects docs)
- #4 [skill] 2026-11-11 · campaign-pages/T02 · my importImage misread:
  `importImage { fill }` only STAGES pixels (format.md 611) — the run-1
  field rendered BLACK because no layer referenced the staged PNG; fixed
  by adding the bg layer · evidence: T02-couponstrip/runs/RECORDS.md
  run 1 · fixed 2026-11-11 (same-session task iteration)
- #5 [engine-finding] 2026-11-11 · campaign-pages/T07 · strokePath treats
  points as DISCRETE dab centers — no interpolation along segments
  (a two-point zigzag row landed only its two end dabs, ~20% coverage;
  dense point lists every ≤15px are required for full coverage). PS's
  brush interpolates along a dragged path; an ops polyline arguably
  should too — worth a Track B decision (interpolate + keep discrete as
  an option, or document as-is) · evidence:
  T07-themes/runs/RECORDS.md runs 1-3 · RESOLVED 2026-11-12 (owner:
  adopt-as-advised): the interpolation was verified LIVE on current main
  for every tool (a T07-shaped two-point color-replace covers 67/67
  mid-row samples on both engines — the run-1 observation predates or
  misread that build), the semantics are now format.md-documented, and
  `discrete: true` (stamps only at the given points, both engines,
  2/67 on the same probe) landed as the explicit opt-out with
  test/stroke-op.test.ts pinning both
- #6 [engine-finding] 2026-11-12 · export-roundtrip gate (@second machine)
  · @napi-rs/canvas's drawImage of a Surface reads the surface's bytes at
  rasterization, NOT at draw-call time: a pooled scratch canvas drawn to
  the accumulator, released, then re-acquired and re-folded by a later
  layer makes the PENDING draw paint the LATER content (the clipFold
  parity fixture's pair2 rendered pair6's ink — probing it required a
  PowerShell-grade bisect because debug getImageData calls force the
  latch and hide the bug). Rule for scratch users: never draw a pooled
  canvas whose backing can be re-acquired and mutated while the draw is
  pending — use a private canvas (compose.ts's fold copy does) or force
  the latch before releasing · evidence: scripts/fold-parity.mjs
  (7-shape clip matrix, 0-delta after the fix) · fixed 2026-11-12
- #7 [engine-finding] 2026-11-12 · zpsd1179 spot check · the loaders' OLD
  FEATURE checks were VERSION EQUALITIES: "group masks require version 3"
  rejected every document claiming 9/10/11 (a v11 doc with group masks —
  exactly what zpsd1179's import produces — failed loadProject outright;
  the Rust whitelist capped at 1..=10 and shared the != 3/5/7 equalities).
  Fixed to the `<` form on both engines (group masks <3, live masks <4,
  EXR/HDR <5, animation <7, whitelist 1..=11); the old-semantics
  rejections (v1/v2 docs) still reject · evidence:
  scratch/v3685 + the zpsd1179 cross-engine run · fixed 2026-11-12
- #8 [engine-finding] 2026-11-12 · zpsd1179 spot check · the Rust
  effect-gradient parser read the GrFl descriptor's stop Lctn through
  parse_percent (/100) while the scale is INTR (0..4096, ag-psd's
  parseGradient) — every 100% stop imported as pos 40.96 and tripped the
  TS loader's pos 0..1 rule (the zpsd1179 render failed on the Rust
  import). Fixed: the grad closure scales by the descriptor's Intr
  (default 4096), mirroring gradient_of; 102 stops import in range ·
  evidence: the zpsd1179 re-import · fixed 2026-11-12
- #9 [engine-finding] 2026-11-12 · zpsd3685 spot check · PSD vector shape
  layers with non-rect geometry import WRONG on both engines: the TS
  importer writes every SoCo shape as a RECT fill of the layer bounds
  (psd.ts's shape map never reads the path geometry — an olive ellipse
  painted as an olive rectangle) and drops the mask asset, the Rust
  importer drops the fill entirely (empty raster, no shape — vscg content
  fill not applied); the layer renders on neither engine as PS does (an
  olive ellipse under the layer mask). The engine SUPPORTS ellipse/round
  rect/path kinds — the importers need geometry-aware shape import (the
  outline lives in the vector path data), then oracle arbitration for the
  exact appearance · evidence: scratch/v3685 ablation (psd006 椭圆 1:
  hidden → ts panel disappears; rs never paints it) · FIXED 2026-11-12
  (Track B, owner adopt-as-advised, ellipse/roundrect scope): BOTH
  importers now classify the path geometry — 4 curved anchors = ellipse,
  8 mixed = roundrect, boolean combos/freeform keep the pixel fallback
  (the 消除星星 lesson stands: the promotion is GATED on the simple
  classification so the naive fill-layer regression cannot recur;
  re-imported + rendered clean). TS: the shape map emits the classified
  kind (the shared rasterizeShapePixels draws all kinds); Rust: the vscg
  content fill promotes through a staged resolution (the fill parses
  before the vmsk block — staged on pending_shape_fill, resolved after
  the walk when the classification agrees) and the Color arm BAKES the
  path silhouette (rasterize_vector_mask shifted into the layer rect) ×
  the solid. Verified: zpsd3685's panel renders the olive ellipse on
  both engines (99,107,84 = 99,107,84) and the cross-engine divergence
  fell 6.155 → 0.096; zpsd1179's residual fell 9.4 → 1.354; the
  boolean-shape PSB (蚂蚁消除) imports + renders clean. Remaining: the
  rasterizer-level AA edges (the text/ellipse bound class, recorded)
- #9 续 (decomposition) 2026-11-12 · zpsd3685 residual decomposed: with
  psd006 ablated on BOTH sides (equalized no-panel state), the ts-vs-rs
  divergence collapses 7.525 → 0.251 mean (px>8 1.05M → 54k) — ~95% of
  the residual was DOWNSTREAM of the missing panel (text AA edges
  blending against the wrong backdrop). The independent remainder
  attributes to: the orbit-ellipse stroke shape (decorative ring — same
  geometry-aware-import family as #9, max 255 where one engine draws it
  and the other does not) and the text glyph AA edges (interiors
  bit-identical; edge pixels only, max 32/255, avg ~20 across the title
  and 06.18 bands — a canvas-vs-Skia text rasterization difference, the
  same class as the recorded image-mask soft-edge bound). Disposition
  (owner call 2026-11-12, adopt-as-advised): the shape ring rides #9's
  fix; the text AA bound is RECORDED as a parity exception in AGENTS.md's
  parity paragraph (+zh) — the narrowing experiment sits on the backlist · evidence:
  scratch/v3685/{residual-map,ablate}.png · open (rides #9 + a bound)
- #10 [material] 2026-11-14 · photographer-raw-batch/T02+T03 ·
  raw-lake-mountains.jpg 源图自带红动中国平铺水印（图库预览 + No:13722071
  编号），显影/导出交付物忠实携带——owner 人审发现；注意区分：导出图右下
  角的 © compo 水印是 T03 的任务产出（设计内），图库平铺水印才是源缺陷 ·
  evidence: materials/raw/raw-lake-mountains.jpg,
  T03-export/runs/2026-11-14/exports/lake/deliverable.jpg · wontfix
  2026-11-14（owner 决定"不是必要的"，存量不换图；选材纪律已收紧：
  新增素材一律跳过图库水印预览图与 AI 渲染图）
- #11 [engine-finding] 2026-11-14 · creator-covers/T01 · addLayer cannot
  synthesize a shape/procedural layer: `fill` (the procedural pixel
  source) is a setMask-only source, addLayer demands imageFile —
  format.md documents layer-carried `shape` specs as editor-written
  rasters, so the AGENT surface has no op path to create a shape layer
  (workaround: generator-drawn PNG asset for the banner). Track B row
  candidate: an addLayer fill/shape raster source. · evidence:
  creator-covers/T01-cover-personal/tools/gen-cover.mjs (the banner
  workaround), src/ops.ts:667 · open
- #12 [engine-finding] 2026-11-14 · creator-covers/T01 · the CLI text
  rasterizer ignores `runs` (styled segments) — the whole block renders
  in the spec-level color (format.md's documented "readers without run
  support degrade"); mixed-style title lines are the cover craft's core
  device, so they compose as SEPARATE per-segment text layers here.
  Track B row candidate: honor runs in rasterizeTextPng. · evidence:
  src/text-raster.ts:34 (no runs handling), T01's l2a/vs/l2c three-layer
  workaround · open
- #15 [engine-finding] 2026-11-14 · product-retouch/T01 · the u2net
  subject matte FAILS near-white-on-white — at threshold 0.5 it ate the
  white sole (Δ58) and the thin white extremities (extent probes read
  pure white); threshold 0.25 recovered the sole partially (Δ24) but
  the thin parts stayed eaten at any threshold. This is the most common
  e-commerce 精修 case (white product on a light studio bg). Track B row
  B8. · evidence: product-retouch/T01-white-bg/runs/RECORDS.md,
  T01-white-bg/runs/2026-11-14/verdict.json (run 1's extent FAILs) · open
- #16 [software] 2026-11-15 · archviz-post/T01 · the lens-effects
  one-settings validation REQUIRES all ~25 fields (flare*/star*/mist*/
  prism*/bokeh*/volumetric*) even though format.md says "All fields
  additive-optional; absent rides the kernel defaults" — the kernel
  semantics are additive-optional but the loader's validation is
  all-required (a partial struct lists every unset field as an error).
  The agent ergonomics gap: a minimal declarative pass-through
  ({ effect: 'volumetric', volumetricDecay: 93 }) is impossible; the
  corpus passes the full struct with documented defaults. · evidence:
  archviz-post/T01-atmosphere/tools/gen-atmo.mjs (the full-struct
  workaround), archviz-post/T01-atmosphere/runs/2026-11-15/verdict.log
  · open
- #13 [software] 2026-11-14 · creator-covers/T02 · an adjustment layer
  written with NESTED params (`adjustment: { type: "camera-raw",
  params: { exposure } }`) validates CLEAN and silently applies NOTHING
  (the schema reads flat keys; `params` is an unknown key nobody
  rejects) — a silent no-op adjustment, the agent's nastiest failure
  mode (reads clean, renders unadjusted); caught only by the T02
  fingerprint band (ratio 1.00). Candidate: strict validation rejecting
  unknown keys inside adjustment records. · evidence:
  T02-cover-still/runs/RECORDS.md run 1,
  T02-cover-still/runs/2026-11-14/verdict.json · open
- #14 [engine-finding] 2026-11-14 · creator-covers/T04 · the CLI text
  rasterizer ignores `direction: "vertical"` (直排, documented in
  format.md) — the block renders HORIZONTAL and clips at the canvas
  (title ink 3.4% in the column window + safe-zone overflow exposed it).
  Same class as #12 (`runs`). Workaround: a per-glyph layer stack (which
  IS the 直排 look). Track B row B7. · evidence:
  T04-cover-ratios/runs/RECORDS.md run 1,
  T04-cover-ratios/tools/gen-ratios.mjs (the glyph-stack workaround),
  src/text-raster.ts (no direction handling) · open
- #17 [engine-finding] 2026-11-15 · print-design/T01 · addLayer rejects a
  shape-only layer (kind "image" + `shape` spec, no imageFile) with
  "image layers need imageFile or imageSource" — the editable-shape
  rasterization rides the EDITOR's shape tool only ("the shape tool
  writes both"); the ops path requires pre-rasterized pixels. The
  corpus workaround: the generator draws the graphics (stroked square,
  disc, divider bars) into PNG assets with @napi-rs/canvas and imports
  them — the declared geometry survives (the mask weave stays a
  setMask op), but a declarative shape layer (one op, re-editable
  color/size per format.md's shape contract) is impossible from the
  agent surface. Track B row B9. · evidence:
  print-design/T01-poster/tools/gen-poster.mjs (the asset workaround),
  the apply error in runs/2026-11-15 · open
- #18 [engine-finding] 2026-11-16 · portrait-highend/T02 · the native
  brush spec's `flow`/`opacity` are normalized 0..1 f32 and any larger
  value clamps SILENTLY to full strength — an agent writing
  Photoshop-units integers (`flow: 25, opacity: 60`, the UI's percent
  reading) gets a FULL-STRENGTH brush with no validation warning; two
  differently-calibrated runs rendered byte-identically before the
  diagnosis. Candidate: reject/clamp-with-warning values >1 in brush
  validation (the sharp edge is agent-shaped). · evidence:
  T02-dodge-burn/runs/2026-11-15..16 verdicts (identical deltas
  +48.5/-58.1 across "different" calibrations), tools/gen-db.mjs (the
  normalized workaround) · open
