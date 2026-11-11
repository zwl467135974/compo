# UI Task Suite — Industry work-scenario acceptance (2026-10-26, round 43)

`npm run tasks:ui` (i.e. `node scripts/ui-tasks.mjs`). Requires `npm run
editor:dev` on :1421. Materials default to a local test directory
(override with `MATERIALS_DIR`) and stage into `tmp/ui-materials/` as
needed (the dev server is jailed to the repo root; `?devfile=` can only
reach files inside it). Screenshots and the ledger land in
`scratch/ui-tasks/`.

## Design principles (why the tasks are shaped this way)

1. **Real interface, real gestures**: every action goes through the real
   UI channels — synthetic PointerEvent/KeyboardEvents hit the same
   handlers a mouse does; menus/dialogs/sliders are really clicked. No
   side-door internal calls to complete "task steps" (the `__compo` dev
   hook is used for assertions and waiting only, never to perform steps).
2. **Real materials, with flaws**: photographers'/designers' real
   deliverables — camera RAW (NEF), layered PSDs, PSBs (with anchored
   group structure), not toy images.
3. **Objective criteria**: every step's pass condition is measurable —
   canvas pixel deltas, regional redness (inject flaw → heal → quantified
   removal curve), manifest structure asserts, save → reopen bit-equality.
   Nothing rests on "looks right".
4. **Industry task chains**, not feature lists: each task is a delivery
   story chaining 5–8 feature points; any broken link fails it.

## Task list (7 tasks, 3 industries)

| Task | Industry | Material | Chain |
|---|---|---|---|
| retouch-raw-grade | retouch | RAW_NIKON_D90.NEF | RAW develop → exposure adjustment layer → save → crop composition → save |
| retouch-icon-heal | retouch | 游戏内-卡牌数字.psb | inject flaw → spot-heal it away → undo restores |
| retouch-mask-paint | retouch | 游戏内-弹窗.psd | mask-mode painting hides regions → invert the mask |
| art-poster-text | art | 我超勇猛-物料五图横版.psb | title text on a 1920×1080 deliverable → free-transform layout |
| art-recolor | art | 极乐楼.psd | global hue +140° recolor |
| design-psd-continue | design | 游戏内-弹窗.psd | take over someone's project: eyes/flip/move → save → reopen bit-equal |
| design-layer-ops | design | 游戏内-卡牌数字.psb | 38-layer project: drag-reorder / group-ungroup / delete |

## Ledger semantics

ALL PASS = the "usable" achievement: the operations retouch artists,
graphic designers and compositors reach for most actually complete
through the interface. Any FAIL = not usable yet. The ledger (per-task
timing and failure reasons) writes to `scratch/ui-tasks/ledger.json`.

## App defects the suite caught on its first run (fixed same round)

1. **Spot heal didn't refresh**: `finishSpotHeal` wrote raster tiles
   directly without ever entering dirtyTiles / invalidating the composite
   — healed pixels only appeared after the next unrelated redraw (the
   preview circle vanished at the same time; the heal looked like it did
   nothing). Fixed: preset dirtyTiles + endStrokeVisual (not
   strokeTilesUpdated — it pins display to strokeDisplay and hides later
   undo restores).
2. **Undo/redo didn't repaint**: undo()/redo() updated state without
   renderChrome — Ctrl+Z moved nothing on screen until the next mouse
   move. Fixed.
3. **activeId dangled after ungroup**: ungrouping removed the group id
   without moving active — the next delete/merge silently no-oped. Fixed:
   ungroup hands active to the first surviving child.
4. **Asset-decode ENOENT blacklisted forever**: reading a layer PNG during
   the import flush hit ENOENT and the old logic blacklisted the layer on
   the first failure (the anchored composite caught it → the whole canvas
   went blank). Fixed: ENOENT doesn't count (the file will land); real
   decode failures cap at 3.

## Methodology notes

- CDP direct connection (spawn local playwright chromium + WebSocket, zero
  new deps), pattern lifted from browser-probe.mjs; `?devfile=` needs a
  real click on `#wc-import` (boot only honors `?project=`).
- Every Page.navigate wipes injected page state — helpers must be
  re-injected inside nav().
- Anchored PSD/PSB imports show only the flattened composite by default;
  the real layers live in a hidden group — tasks either light the group's
  eye (the anchor auto-vacates) or work on the composite directly.
- The lazy asset cache only decodes the render closure: a selected layer
  inside a hidden group never decodes; painting tasks must pick a layer
  whose chain is fully visible, or warmAssets + wait for the decode.
- Spot-heal is async-feeling (fill happens after release); sleep ≥1.5s
  before asserting.

## Round 44 — three hard scenarios (10 tasks all green)

| Task | Industry | Scenario |
|---|---|---|
| design-precise-cutout | design | precise cutout: ML subject select on the card PSB (64% coverage) → selection to layer mask → the subject's core pixels kept, everything outside transparent |
| design-object-transplant | design | transplant: import an unrelated game icon into an unrelated sunset-photo project (5→28 layers) → ML matte mask → free-transform move+scale (512→444px) |
| art-from-nothing | art | from nothing: blank page → gradient sky → big soft brush cloud → ellipse sun (pixel-exact foreground hit) → title text → save |

Defects caught and fixed while hardening the suite:

- **"Selection → layer mask" existed only in the command palette**
  (reachable only via Ctrl+P) — neither the context menu nor the layer
  menu had it; an artist could not find it from any regular entry. Added
  to the layer menu + the context menu (appears with a selection + a
  plain image layer).
- Suite engineering: `?devfile=` + `?project=` combined navigation, the
  fit-view letterbox trap ("screen ratio ≠ document ratio" sampling —
  drags/samples always anchor through toScreen/toDoc), a 30s watchdog on
  CDP evaluate/send (a hung renderer no longer drags the whole suite
  down), auto git-restore of the demo after each task (failed tasks'
  imports no longer stack up).

## Round 45 — full reachability sweep + real commission cards

### Reachability sweep (scripts/ui-coverage.mjs)

Click all 43 menu items across the 7 menus on the real UI; criterion:
dialog opens / composite changes / history advances / state changes —
NONE of those marks the item suspicious. Result: **43 items, 0 NOTHING,
0 errors**. The sweep caught and fixed: **alert() blocked the render
main thread** (showError became a queued in-app error dialog — one error
popup used to freeze the entire interface and all automation).

### Commission cards (the brief's authority moves to the industry, not the implementer)

Brief sources: sky replacement (Skyylum's full flow: mask, edge blend,
light match), tourist removal (content-aware, texture continuation),
transplant (PS tutorial sites: alignment, light matching), layered
delivery spec (before/after + layered PSD + JPG). The bar = the client's
/tutorial's acceptance language, all quantified:

| Task | Commission | Acceptance criteria |
|---|---|---|
| brief-sky-replace | dusk → night sky | sky color changes (sampled vs night blue) · mountain anchors unmoved · no white fringe on the ridge (brightest channel ≤200) · layer count grows |
| brief-print-delivery | print delivery | the export dialog carries CMYK · the CMYK soft-proof entry works |

12/12 all green.

## Round 46 — commissions grow to 5 (15/15) + clip-guard fix + PSD export

New commission cards:

| Task | Commission | Acceptance criteria |
|---|---|---|
| brief-tourist-removal | remove a passer-by | inject a red passer-by (redness 170) → content-aware removal (→ -8, no residue) → revision undo restores (→ 170) |
| brief-light-match | transplant lighting match | clip-style exposure adjustment leaves the transplant vs scene luminance ratio at 1.03 (spec ±25%) |
| brief-psd-delivery | layered PSD delivery | the export dialog has a PSD exit → the engine reads every pixel layer back |

Caught and fixed this round: **the clip-mask button refused adjustment
layers** (the engine's clip override path supported it long ago — a pure
UI guard `kind !== 'image'` mis-killed it) — PS's "adjustment clipped to
the layer below" is the standard local-grading workflow; now allowed
(groups still excluded).

Capability gap recorded (real gap vs PS, unfixed): **PSD export baked
adjustment layers into the composite** and wrote no adjustment records —
on layered delivery the client saw no editable curves/hue layers in PS.

## Round 47 — gap #46 fixed: PSD export writes LIVE adjustment layers + the sweep gate grows to 82

- **#46 fixed**: PSD export now writes **live adjustment-layer records**
  for the types PSD itself supports (exposure/levels/curves/hue-sat/
  vibrance/brightness-contrast/invert/threshold/posterize/channel-mixer/
  photo-filter/selective-color), including clipping (clipTo → clipped
  flag); engine-specific effects (blur/grain/bloom…) still bake and are
  reported as baked. The written records read back through ag-psd with
  parameter-exact values (gamma via ×100 fixed point, two-decimal
  precision). Unit tests 102 (the adjustment-export round trip added).
- **The sweep gate grows to 82**: 43 menus + 21 tools + 19 adjustments
  all clicked point-by-point (tool = state-switch assert, adjustment =
  dialog-open + history-advance asserts), 0 NOTHING.
- brief-psd-delivery's asserts tightened: every layer (adjustments
  included) must read back.

## Round 47 addendum — the history panel + text scale-faithful reflow

- **History panel**: the status bar's "undo N · redo M" is now clickable
  — the panel lists the whole history (current state highlighted, redo
  entries with ↷); clicking any step jumps there (the stack walks both
  ways, landing exact). Gap-list item 4 closed.
- **Text scale-faithful reflow**: after a text layer's free-transform
  commits, the glyphs REFLOW at the new box size (font size scaled,
  per-run styles kept, PNG re-rastered) — no more blurry upscaled old
  bitmaps; this is the key capability of "an editable text layer" (gap
  item 1, step one). The art-poster-text task asserts it forever: the
  font size grows after scaling (48→105) and the PNG changed.
- Sweep coverage final: **82 items** (43 menus + 21 tools + 19
  adjustments), 0 NOTHING.

## Round 48 addendum — 15/15 re-verified (with the text-reflow asserts) + installer forensics

The full 15 re-ran green after the history panel / text reflow landed.
D5 forensics landed: `npx tauri build` exit=0 producing a self-contained
**MSI 12.59 MiB + NSIS setup.exe 11.68 MiB** (u2netp and the camera
proofing tables ship inside). Unverified: install-and-run on a clean
machine/VM.

## Round 50 — vector/pen foundation: path shape layers + reflow (16/16)

- **Pen tool (P)**: click drops anchors, rubber-band preview (the first
  anchor shows a square hint to close), three closing gestures (back to
  the first anchor / Enter / double-click), Esc cancels. Closing commits
  a **vector shape layer** (`shape.kind: "path"`, ≥3 anchors, layer-local
  coordinates, even–odd fill — concave polygons correct). The format
  gained it additively (docs/format.md synced).
- **Shape-layer transform-faithful reflow**: free-transform re-rasters
  shape layers at the new box (vertices scaled, new PNG, its own undo
  step) — scaling is vector-sharp, not a soft resample; the same
  contract as text layers (immutable raster: every reflow writes a new
  imageFile, undo walks back cleanly step by step).
- **The shape dialog reworked**: zero list mutation before OK (cancel
  needs no rollback); recolor/width/corner-radius all go through the same
  immutable reflow path — fixing the old cover-write where "recolor then
  undo left the pixels recolored"; path shows its anchor count.
- **Drive-by fix**: the line tool couldn't draw horizontal/vertical lines
  (zero-height/width boxes were rejected) — line boxes pad to 1px.
- The rasterizer split into `editor/src/shape.ts` (pure module: the shape
  tool, the edit dialog, transform reflow, the PSD import worker, and the
  Node unit tests share one geometry source; the worker no longer drags
  in all of tools2d).
- **New card design-pen-vector** (16th): 4-anchor rhombus on a blank page
  → close asserts (path layer, 4 anchors, center = foreground) → Ctrl+T
  scale asserts (imageFile changed = reflow proof; scanline transition
  ≤4px = visually sharp) → double-click recolor + Ctrl+Z back. **16/16**.

## Round 51 — text deep water: paragraph layout (17/17)

- **Paragraph box (point vs paragraph text)**: dragging the text tool on
  blank space first draws a dashed paragraph box (PS semantics); the text
  wraps greedily at the box width; a plain click stays point text
  (wrapping at the canvas edge).
- **Align/leading/tracking all real**: TextSpec's align (left/center/
  right) and the new lineHeight (multiplier, default 1.25) and
  letterSpacing (px, may be negative) reach the options bar (three align
  keys + leading + tracking); the open session reflows live and re-edit
  echoes them. The layout math split into the pure module
  `editor/src/text-layout.ts` (wrap/align/leading/per-line styles, Node-
  testable); rasterization goes through ctx.letterSpacing (Chromium 99+;
  engines without it degrade gracefully to 0).
- **Transform reflow scales the layout parameters too**: after Ctrl+T the
  reflow scales the paragraph box width and tracking proportionally,
  otherwise the new raster still wraps at the old box width.
- **Text re-edit went immutable-raster**: writes a new imageFile (the same
  contract as shape/text reflow), fixing the in-place cover-write where
  "edit text then undo left the pixels as the new content".
- **A UX defect only real machines expose**: clicking the options bar
  (align/leading…) while the text editor was open got mis-committed by
  the mousedown-outside guard — the chrome regions (options bar/toolbar/
  menus/panels) are now exempt (PS semantics: restyling doesn't break
  typing).
- **PSD export writes live text records**: content (\r line breaks), the
  PS full font name (CSS family→PostScript mapping), size, fill color,
  alignment (justification), leading = size × multiplier, tracking =
  px/size × 1000‰, per-run styles, paragraph-box bounds — in Photoshop
  the text stays an editable object (it may prompt a re-render). Unit
  tests read every field back.
- **New card art-text-layout** (17th): drag a 400px box → a 22-char
  sentence auto-wraps (4 ink bands in the line profile) → leading 1.8
  (band gap 71 ≈ 72px) → center (ink center = box center) → double-click
  re-edit, change to right-align (right edge 492 ≈ 500, imageFile
  changed) → Ctrl+Z back to center. **17/17**.

## Rounds 52–54 — debt + layout deep water + anchor-level editing (20/20)

- **Round 52 (code debt)**: the external-change watch's native confirm()
  became the in-app dialog (the promptText family, Enter/Esc answerable,
  re-entry guarded). Two **real human-machine cooperation defects** dug
  out and fixed: ① the guard path advanced the baseline before comparing —
  an agent's external write landing inside autosave's 4s quiet window was
  **swallowed forever** (the baseline had updated, never re-checked);
  ② autosave didn't validate the disk baseline before writing — it would
  **silently overwrite** an agent's freshly written manifest. Now
  saveAndSync compares mtime before writing, refuses on drift (memory
  keeps the human's edits) and yields to the ask. The new card
  agent-conflict-guard (18th) verifies both directions ("keep mine" /
  "take the disk version") — a path automation could not reach in the
  native-confirm era.
- **Round 53 (layout headroom)**: **vertical text** (columns run
  right→left, leading acts as column gap; PSD export orientation=
  vertical); **path text** (with a pen path layer active, clicking the
  path with the text tool lays glyphs along it, rotated by the tangent,
  walking the arc length, overflow hidden — the pure layoutOnPath
  function is unit-testable); **bold/italic faux styles** (B/I buttons,
  canvas shorthand + PSD fauxBold/fauxItalic). Transform reflow scales
  path points too. Canvas2D cannot toggle OpenType features (ligatures
  follow the font's default shaping) — honestly recorded as an engine
  boundary. The new card art-text-deep (19th): 2 vertical columns
  right-deep-left-shallow (13/7 chars) ✓ bold ink 724→1062 ✓ path text
  5788 ink dots along the segment ✓.
- **Round 54 (anchor-level editing + bézier)**: the pen **drags symmetric
  handles** for bézier curves (de Casteljau adaptive flattening feeds the
  even–odd fill, ≤0.25px flatness); an active path layer shows anchors/
  handles, **drag an anchor** (handles travel, re-based to a new ink box,
  immutable reflow), **Alt+click deletes an anchor**, **click a segment
  inserts one** (curves split via de Casteljau, each half keeping its
  handles — insertion never flattens the curve). Dug out and fixed an
  **undo snapshot ordering defect**: anchor editing mutated the shape
  members before the reflow (the internal snapshot taken after the
  mutation) → undo restored the mutated state; now the snapshot is taken
  at pointerdown and carried through pushManifestHistory. The new card
  design-anchor-edit (20th): 4 anchors all with handles ✓ drag-reflow
  (doc y 150→80, new raster) ✓ Alt-delete 4→3 ✓ undo →4 ✓ curve insert
  →5 keeping handles ✓.
- Unit tests 175 (vertical column order / arc-length tangents / bézier
  flatten-fill / split-keeps-shape / handle loader validation / PSD
  orientation+faux read-back), 20/20 tasks, the sweep at 83 items with
  0 NOTHING.

## Round 55 — borrowing Compositor 1.5.10/1.5.4: align+distribute, line styles, crop ratios (22/22)

The reference repo updated to v1.5.11 (local +113 commits analyzed; see
ROADMAP's R55 section).

- **Align & distribute** (porting LayerAlign, MIT): the pure-geometry
  module `editor/src/align.ts` (6 alignments + 4 distributions, Node
  tested). DocumentModel computes the move units by **ink box** (through
  TreeRenderer's doc-space raster — the same machine as PSD export; text
  layers by glyphs, not the canvas box): each selected layer auto, a
  selected group as a whole (its layers move with it); the align target =
  the active selection → a single item against the canvas → otherwise
  the union box; offsets rounded, one undo step. Entries: the move
  toolbar's "align/distribute" panel (10 icon cells, the unavailable ones
  disabled) + 10 layer-menu items.
- **Line tool styles** (aligned to Compositor 1.5.4's line-style): width
  (1..5000) / solid·dashed·dotted / butt·round·square caps (dotted forces
  round), rasterized as arc-length predicates (on 3w off 2w; dotted's
  short window + round cap closes into dots). Options bar + shape dialog
  + transform reflow all scale the width.
- **Crop ratios**: free/canvas/1:1/4:3/3:4/16:9/9:16/2.39:1/custom(w:h),
  constrained inside the drag fitting the larger axis and staying
  centered; **live preview shipped for the first time** (crop drags used
  to show nothing; the preview mirrors the ratio constraint).
- Two new cards: design-align-distribute (3 rectangles multi-select →
  equal gaps 149/148 → left-align x all equal → undo restores),
  art-line-crop (8px round-cap dashed ink 360/620 with the cap past the
  start → 1:1 crop 420×420 → undo restores). 22/22.
- Unit tests +4: align offsets / distribute centers / equal gaps /
  fewer-than-three no-op; line width-row coverage / dash gaps / round cap
  past the end / dotted forces round; loader lineWidth/Style/Cap checks.

## Round 56 — borrowing Compositor 1.5.5: RGB split + channel pack (24/24)

- **RGB split** (porting their spectral-dispersion kernel to CPU): the
  adjustment layer `rgb-split` {amount 0..200, radial, blur 0..100}.
  Per pixel a 14-tap spectral sample along the split axis (blue→green→
  red ends, smoothstep weights + per-pixel jitter against banding), with
  a two-way 9-tap ghost; linear = horizontal split, radial = fan from the
  center by distance (the center sharp); edges sample outward,
  premultiplied throughout. A hard edge fans into a continuous spectrum
  rather than three copies. Panel entry (options + dialog sliders + the
  radial toggle).
- **Channel-pack export** (game texture maps): the export dialog gains
  `Channel Pack (RGBA pack)` — R/G/B/A each take a layer's luminance
  (Rec.709) or black/white, layer names r/red/metallic etc. auto-preset
  (Compositor's heuristic; alpha defaults white = opaque). **Handwritten
  PNG encoding** (src/channel-pack.ts, dual-target): the canvas store is
  premultiplied and alpha=0 loses color — packed maps need it kept;
  hand-rolled IHDR/IDAT (zwrap zlib) bypasses the canvas. The card
  decodes the PNG end-to-end and asserts all four channels value-equal.
- **Two real gaps fixed in passing**: ① the adjustment panel's dropdown
  was static HTML — sharpen/denoise/lens-correction/CA/defringe/vignette-
  correction/calibration were 7 adjustments the ENGINE had and the PANEL
  lacked (a reachability defect), all added (the sweep's adjustments
  19→27); ② **the context-menu "rename" had always been broken** — the
  notify rebuild while the menu was open detached the captured row, the
  input landed in a detached node invisible; it re-queries on click now.
- Two new cards: retouch-rgb-split (a black/white hard edge → dark-side
  blue fringe [0,39,193] / bright-side [70,224,255], far side intact,
  radial center sharp [255,255,255]), game-channel-pack (r/g/b/a four
  layers auto-preset → the packed PNG decodes RGBA=[200,150,100,220]).
  24/24.
- Unit tests +3: spectral fan (dark-side blue tilt / bright-side red loss
  / radial center sharp), loader validation, the handwritten PNG
  (alpha=0 keeps color + the luminance plane).

## Round 57 — borrowing Compositor 1.5.4: PDF import (25/25)

- **PDF import (one layer per page)**: pdfjs-dist (pure JS, no native
  deps — the "runs for everyone" floor; the worker rides Vite's asset
  pipeline into the bundle, no runtime downloads). Pages raster at
  **300 DPI** (pt × 300/72), a single page capped at 12MP (A4 ≈ 8.7MP;
  poster-size pages scale down by the cap, accepting under 72dpi — the
  memory budget wins). Into an existing canvas each page fits the canvas
  (the image-import semantic); with no project open the document is
  created at page one's 300dpi size. The render core `editor/src/
  pdf-import.ts` is factory-injected (browser DOM canvas / Node napi
  share it), the browser loader `pdf-import-ui.ts` (modern build + worker
  URL, falling back to main-thread rendering).
- **Engine upgrade in passing**: src/pdf.ts's writer generalized to
  `encodePdfPages` (an N-page Kids tree; single-page encodePdf delegates)
  — fixing a Kids-reference missing-space concat bug and paving multi-
  page export.
- **Dependency**: pdfjs-dist 6.4 (+~1MB-class installer size,
  self-contained unchanged).
- The new card design-pdf-import (25th): a fixture script generates a
  two-page red/blue PDF → through the real import button → one layer per
  page (5→7) → fit the 512 canvas width + the 1.5 aspect → the top blue
  page's ink matches per channel. 25/25.
- Unit tests +1: multi-page write → pdfjs read-back (page count/MediaBox)
  + the 300dpi scale clamp (a poster page under 72dpi but inside 12MP).
  Pixel-level render asserts live in the browser-side card (napi canvas
  native-crashes inside pdfjs render — a pure test-environment issue,
  recorded).

## Round 58 — borrowing Compositor 1.5.6: GIF layers (26/26)

- **GIF layers (v7 frame animation, the lean version)**: a hand-written
  dual-target codec src/gif.ts — decode (variable-width LZW, interlaced
  four-pass, local color tables, transparent-index handling, disposal
  0–3 composition, NETSCAPE loop) and encode (median-cut quantization:
  exact palette at ≤255 colors, a 5-bit nearest-color cache, full-frame
  descriptors + disposal 2, per-frame delays, the loop extension) —
  zero deps, pure TS. Compositor leans on ImageIO/CoreGraphics; our
  runs-for-everyone floor wants a CPU-pure implementation — this file is
  the spec. **Interop verification caught a real bug**: the NETSCAPE
  application block lacked its 11-byte length prefix (our own decoder
  was symmetrically wrong so it self-round-tripped; Chromium rejected
  it); after the fix browser createImageBitmap/ImageDecoder both decode,
  and Windows' own 200-frame animation decodes too.
- **manifest v7**: layers carry animation{frames[], loopCount}, frames
  fully materialized as full-canvas PNGs (deltas composited at import);
  imageFile mirrors frames[0].file — old readers render frame 0 still,
  CLI/probe/MCP deterministic frame 0. The compositor gained an
  animationFrame hook (live playback and export go through it; plain
  rendering doesn't).
- **The editor's timeline bar**: play/pause (one clock drives every
  animated layer on its own schedule), thumbnail frame-walking on the
  canvas, per-frame retiming (seconds), duplicate/delete frames — all
  withUndo reversible. The export dialog gained GIF: the topmost visible
  animated layer is the timeline; the editor and `compo render -o
  out.gif` share the encoder.
- **The op surface**: addLayer.imageSource=.gif imports in one call;
  setLayerAnimation replaces the block (retime/delete/duplicate are
  array edits), updateLayer refuses animation to keep the mirror
  invariant.
- The new card design-gif-timeline (26th): cold-start devfile imports a
  4-frame bouncing ball → the canvas sizes to the GIF + v7 +
  delay/loop asserts → frame-walking moves the ball → retime 500ms →
  duplicate/delete → playback advances → export read back through the
  browser's native ImageDecoder (frame count/delays/ball position match
  per frame — Chromium and our encoder proven consistent).
- Unit tests +6: codec round-trip (odd sizes/interlace/delays/loop),
  median-cut tolerance, fixture decode (ball position/interlace/uneven
  delays), loader v7 validation, ops import+edit+strip, renderProjectGif
  frame walkthrough. The fixture demo/bounce.gif entered the repo (824B).

## Round 59 — borrowing Compositor 1.5.7: lens effects, CPU cut (27/27)

- **The lens-effects adjustment layer**: five optics in one type —
  anamorphic flare / starburst / mist / prism / bokeh — each made from
  the picture's own light in linear light. src/lens-effects.ts is a
  pure-CPU float-plane port of the LensEffects.swift optics (the
  runs-for-everyone floor rules out CoreImage/Metal): squeeze streak →
  anisotropic separable gaussian, big σ via downsampled proxies, O(n)
  monotonic-deque morphology, the >0.95 threshold path measuring a
  light's size and solidity against the picture's own peak, aperture
  discs (round/hexagon/oval/cat's eye + rim) convolved on a
  radius-scaled proxy.
- **The dialog is Compositor's one-dialog model**: an effect dropdown,
  each optic's own sliders (threshold always); bokeh gains a shape
  select, prism a both-ways toggle.
- Card retouch-lens-effects (27th): dark scene + a 12px lamp → anamorphic
  blue-coated streak (B 29 > R 22, off-row clean) → starburst
  discriminates (167 vs 75) → bokeh disc holds (320 vs 72) → effect
  selection survives the dialog close. 27/27.
- Unit +7: each effect's optics asserted numerically + loader gates +
  applyAdjustment dispatch (131 tests).

Lesson: **effect sizes are proportions of the longer side** — on a small
canvas a lamp must keep its real proportion (12px of 400; a 40px "lamp"
is a softbox and every streak smears), and starburst's default angle is
15° — zero the angle or probe along the 15° axis.

## ② Step 1 experiment — 2026-11-11, full run (27/27 USABLE)

The adoption gate's step 1 (agent-driven real-task GUI pass) ran fully on
the in-house suite: first run **15/27**, final run **27/27 all pass**
after per-item root-cause analysis. What was fixed, in three classes:

**App defects (real bugs, caught by the tests)**
1. **PSB import was broken in the browser entirely**: the 蚂蚁消除 psb
   failed to parse with "process is not defined" — `src/psd.ts`'s
   `process.env.COMPO_PO_DEBUG` debug guard exploded inside the editor's
   import worker (warp smart objects ride readPsdPlanes and hit it
   exactly). The five same-class guards in `src/atn.ts`
   (COMPO_ATN_TRACE) were fixed in the same pass: dual-target modules
   guard every `process` touch with `typeof process !== 'undefined'`.
   **Engine-side (node) tests can never see this class of defect** — only
   the real browser GUI path catches it, which is exactly why ② step 1
   exists.
2. A known environment item alongside: a stale vite optimize cache makes
   pdfjs dynamic imports 404 ("Failed to fetch dynamically imported
   module …/pdfjs-dist.js") — restarting the dev server (clearing
   node_modules/.vite if needed) heals it; not an app defect.

**Stale test gestures (the app is right — PS semantics)**
3. Text commit: bare Enter has been a NEWLINE since 2026-11-09 (IME-safe:
   only Ctrl+Enter commits — the placeholder says so) — the suite's four
   gestures now send Ctrl+Enter.
4. Double-click semantics: since the ✗37 audit, double-clicking the NAME
   = rename and the THUMBNAIL = open that layer's editor — two suite
   gestures now click the thumbnail.

**Suite robustness**
5. brief-psd-delivery's composite-ready wait times out in back-to-back
   full runs and passes solo — load-related flakiness; the waits were
   widened to 30s.

**The friction list (real additions this round)**: NO new interaction
gaps — all 27 task chains complete (RAW develop, PSD/PSB import, PDF
import, the GIF timeline, pen vectors, bézier anchors, align/distribute,
channel packing, lens effects, CMYK delivery, the external-change
conflict ask), i.e. the three industries' most-reached operations have
reached the "usable" bar in the interface. The friction list's next
input comes from ② step 2: human pilots.
