# compo's iteration list, from the portrait replication line (2026-11-24)

[English](compo-iteration-list-2026-11-24.md) | [中文](compo-iteration-list-2026-11-24.zh-CN.md)

The Genesis replication line (line art 11-13 → 11-20, colour 11-20 → 11-24)
was run as a real task: paint a photograph with zero photo pixels, the owner
correcting by hand. It is the longest task compo has been driven through —
about 280 commits, both agent surfaces and the editor in daily use — so it
is also the best evidence yet of what compo should get better at. This is
the audit: what the line actually used, where each surface stood, and what
to build. Everything below was read in the tree at commit 8e26d60 (file and
line given); nothing is taken from memory.

## 1. What compo was used for

- The final colouring toolkit (`demo/paint/`, 3,050 lines) calls five ops:
  `updateLayer` (14 call sites), `importImage` (7), `addLayer` (5),
  `removeLayer` (2), `setMask` (1). All five store or remove pixels. compo
  has 56 ops; not one that produces pixels is in the painting. The features
  stage alone has 127 lines of raw 2D-context calls, and nine files import
  `@napi-rs/canvas` directly.
- What the toolkit borrows from compo is the frame, not the imaging:
  `applyOps` (atomic apply + validation), the loader, the renderer, the path
  tracer.
- What held for the whole line: the project-as-folder under git (every step
  revertible, the owner signs off commits), `applyOps` (no wrecked document
  in about 280 commits), the compositor (26 layers, clips, masks), the live
  view.

So compo was a reliable document format, transaction engine and compositor.
It was not the imaging and measuring toolbox this work needed: the agent
wrote that itself, on raw canvas, and met every engine quirk doing it.

## 2. The two surfaces, area by area

The north star says human editing is the product. The first version of this
list was written from the agent's side; the editor was audited afterwards
and changed it (§4).

| area | editor (the human) | agent (ops · MCP · CLI) | the gap is on |
|---|---|---|---|
| 1 looking and comparing | zoom, navigator, rulers; Alt+click on an eye solos a layer; a floating reference window (image, zoom, eyedropper) that is not linked to the canvas; the 差值 blend mode by hand; a 10×12 ΔE grid compare inside the face panel | `compo_render` writes the whole image only — no rect, scale or layer subset, and no image back over MCP; `compo_face_grid` ranks grid cells | both: a comparison is by eye in a 324×260 panel, or a full render cropped by a script |
| 2 measuring | cursor position in the status bar; the eyedropper sets the foreground colour | `compo_probe`: RGBA at points; mean / min / max / coverage for rects | both: no histogram anywhere, not even in Levels and Curves; no info panel, no statistics by mask, no profiles, no difference against a reference |
| 3 selection and masks | wand, colour range, luminosity mask, object and subject select, expand, contract, feather, edge-aware feather, 选择并遮住 (smooth, shift edge, contrast, feather; the output is a selection or a layer mask), 清理蒙版 | `setMask` with a file, a colour key, a luminosity band, a colour range, the ML subject, a region snap; `pathToMask` | the agent: the refine chain and expand / contract / feather of an existing mask are editor-only. Both lack a boundary snapped to image edges, a zoomed refine preview, and masks from the face parse's classes |
| 4 tone into colour layers | curves, levels, gradient map with a ramp editor, 25 kinds in the 调整图层 menu; `posterize` and `threshold` are in the format but have no editor dialog | the same adjustments, 41 kinds in the engine | both: no solid-colour layer kind, no "tone bands as layers". This line's rule was "no photo pixels", and an adjustment over the photo is the photo |
| 5 strokes from a field | the brush family (38 built-ins, presets, .abr), power stroke; the face panel's planner, driven by the parametric fit | `strokePath`; `addStrokes` (10,000 per layer); `planStrokes` (fit-driven) | both: no stroke planning from a direction field measured on an image |
| 6 the owner's correction | the layer lock (the editor refuses paint, move, transform, delete); an external-change watch with an all-or-nothing choice; autosave; a manual export of this session's v2 strokes | 13 brush-type ops refuse a locked layer; `replaceImage`, `importImage` when `as` names an existing image, `removeLayer`, `updateLayer` and `setMask` do not check it; no author on a stroke | both, and it is the most serious row: §3.5–3.7 |
| 7 looking before committing | dialogs keep a snapshot from before they opened and Cancel restores it; sliders preview live; everything is undoable | `compo_apply` returns a text report; the pixels show only after a full render | the agent — and the editor cannot review an agent's change: with a clean document it reloads silently, and the reload clears the undo history |
| 8 replay | adjustments re-open; v2 strokes replay bit-identically; a linear history dialog; a crash journal | ops replay by `opId`; nothing records which op made a layer | both: baked pixel operations have no recipe; no snapshots; no project hygiene (12 image files the manifest does not reference: 9 leftovers and 3 the stroke stage reads as inputs) |
| 9 live view and instances | the editor reloads an agent's write within 1.5 s when the document is clean | `compo watch`: whole-image live view with a path-keyed OS-temp instance lock, refusal/`--force` takeover and close cleanup | the watcher and Tauri shell guard one instance; the shell's release build was launched twice on 2026-11-30 (ROADMAP) — the installed copy was not |
| 10 models | face parse over wasm (0.5–2 s), the model an optional 50 MB fetch | the `faceParse` op, the model optional | both: the hard floor says heavy assets ship in the installer; face-parse installer inclusion remains owner/license-gated |
| 11 clearing a clip | works | impossible over JSON: `null` is rejected by validation and `undefined` cannot be sent | the agent (verified: "clipTo must be a non-empty string") |
| 12 incremental rendering | yes — the changed layer's dependency cone | no — every render is the whole document | the agent |

Where the evidence lives:

- reference window `editor/src/reference-window.ts` (canvas 324×260, lines
  80–81); solo `editor/src/layers-panel.ts:223–228`; grid compare
  `editor/src/face-paint-panel.ts:338–350`.
- `compo_render` and `compo_probe` schemas `src/mcp.ts:173–200` and
  `339–352`; MCP returns text only.
- status bar `editor/index.html:347–355`; "histogram" appears in the editor
  only as the comment on Auto Levels (`editor/src/document.ts:1336`).
- selection toolkit `editor/src/selection.ts` (wand 142, colour range 174,
  edge-aware feather 182, feather 224, expand / contract 277) and the Select
  menu `editor/src/main.ts:4622–4660`; 选择并遮住 `editor/src/main.ts:4193–4315`
  over `src/paint/refine-mask.ts:86–99`; `setMask` `src/ops.ts:61–82`.
- layer kinds `src/types.ts:416`; mask `src/types.ts:96–106`; the adjustment
  kinds `src/types.ts:265–412` against the editor's list
  `editor/src/dialogs.ts:70–100` ("posterize" occurs nowhere in `editor/src`).
- locks: the 13 checks `src/ops.ts:1168–3199`; `importImage` `src/ops.ts:3398–3413`
  (it writes `images/<as>.png` in place); `replaceImage` `src/ops.ts:3414–3440`;
  `removeLayer` `src/ops.ts:1397`.
- external watch `editor/src/main.ts:413–452`, autosave `398–411`, history
  cleared on load `editor/src/document.ts:434–435`, stroke export
  `editor/src/main.ts:5160–5185`; the luminosity-mask entry
  `editor/src/layers-panel.ts:482`.
- `compo watch` `src/watch.ts`; Tauri dependencies `src-tauri/Cargo.toml:10–16`;
  the wasm face parse `editor/src/ml-parse-web.ts:1–8`.
- clearing a clip in the editor `editor/src/main.ts:5527`; the validation
  `src/loader.ts:1019–1021`.
- incremental compositor `editor/src/live.ts:1–6`.

## 3. The list, in order

Sizes are relative estimates. "Both" means the same kernel lands format-first
and appears on the two surfaces together, which is the project's standing
rule.

*Where the list stands, 2026-11-28.* 3.1–3.11 are landed, tails included:
the 3.3 `refineMask` Rust mirror, the model in the checkout and in the
installer's resources (the owner's decision of 2026-11-28), and what 3.9 and
3.10 had left open on both engines — the dialog's knobs and a draggable
preview, a bake that is the records' pixels, copy-on-write for the agent's
batches, and the Rust engine stamping what the TS engine stamps. **The §5
closing card is closed on the agent surface**: the portrait is painted
through compo by one command, and the task card holds the deliverable, the
parameters and the project. Left by the owner's choice (2026-11-28: the face
line's own work, not this list's): the command's entry in the editor (closed
2026-11-30: 图层 › 手绘肖像… — ROADMAP), and
the likeness gap the cold judges name, which is the kernels' work (closed
2026-11-29: the portrait is glazed — ROADMAP). The face
line finishes in TS first — the owner's decision of the same day (ROADMAP):
what is still being built is built in TS, and mirrored to Rust after. The
Rust `apply` mirrors `fieldStrokes`' planner since 2026-11-28, and 配方…
re-runs a raster transform's recipe in place since the same day (ROADMAP).

### P0 — nothing new in the format or the engine; every task repeats them

**3.1 A way to look (both, M).** `compo_render` takes a rect, a scale and a
layer subset, and returns the image as MCP image content. The editor gains a
linked comparison: a reference layer against the composite at the same zoom,
with blink, wipe and difference. The face panel's `gridCompare` is generalized
to a mask or a rect and offered as a command.

*Landed 2026-11-25.* A `compo_render` view takes `rect`, `scale`, `layers`,
`channel` (`mask` / `alpha` as grey) and `backdrop`, and answers with the
image itself (≤ 1024 px; a full-resolution file with `out`); a rect is
composed at its own size when every input is per-pixel — tested bit for
bit against the cropped full render. The editor's 视图 menu has 对照图层…
with 闪烁 / 擦除 / 差值 in the canvas's own zoom and pan, and 网格对比…,
whose heat is drawn over the canvas. `compo_face_grid` takes a rect, a
layer subset and a mask, and compares any layer — hidden ones included.
Two traps found on the way: the compositor skips hidden layers, so "look
at this layer" now forces a named layer visible; and the face panel's grid
compare used to bake its heat into the paint layer's pixels — it no
longer touches pixels (ROADMAP, 2026-11-25).

**3.2 A way to measure (both, M).** In the editor: a histogram in Levels and
Curves, a histogram panel, an info panel with position, colour and depth. On
the agent side `compo_probe` learns statistics by mask (percentiles, mean,
signed and absolute difference against a reference layer), row and column
profiles, line tracking, and a direction field. Nearly every shape in the
portrait came from a scan of this kind, written as a throwaway script.

*Landed 2026-11-25.* `compo_probe` takes `stats` (percentiles, spread,
clipping, a luma histogram — of the composite or one layer, under a mask,
against a reference layer), `profiles`, `tracks` and `fields`; the same
kernels (`src/paint/measure.ts`) run in the editor's 直方图 panel, behind
Curves and Levels, and in the 信息 panel (position, RGB, hex, HSB, alpha,
size, depth, zoom). On the portrait: the skin inside the skin mask is 0.4
luma from the photo's on average and 5.8 in absolute terms; the jaw line
tracked from the chin reads as a smooth curve with a jitter of 0.6; the
hair's field is arrows with a coherence above 0.7 (ROADMAP, 2026-11-25).

**3.3 The mask ops that are missing on the agent side (agent, S).** The
refine chain (`refineSelectionMask`: smooth, shift edge, contrast, feather),
expand, contract and feather applied to an existing mask, and one op that
turns face-parse classes into masks. The kernels exist; only the ops are
new. On both surfaces afterwards: a boundary snapped to image edges within a
radius, and a refine preview that zooms to pixels.

*Landed 2026-11-25, both halves.* `refineMask { expand, smooth, shiftEdge,
contrast, feather, guided, snap, invert }` runs the editor's kernels over
a layer's mask in place (a layer without a mask starts from its own
transparency); `setMask { faceParse: { from, classes } }` turns the
classes of a parsed photo into a mask. The snap is a new kernel (the
outline moves onto the image edges it reaches within a radius) and it is
in 选择并遮住 too, with a 黑白 view and a preview that opens on the
selection at pixel zoom; the face panel gained 解析类别 → 载入选区 / 设为
蒙版. The kernel tests found the editor's Expand / Contract broken (it
moved the selection up-left and zeroed its last rows); fixed.
*2026-11-28: the Rust engine mirrors the op*, mask for mask — every pass,
the chain, the two passes that read the image and the refusals, checked
against the TS engine on a synthetic picture and on the portrait
(`scripts/rust-refine-mask-parity.mjs`, 22 cases). For `guided` / `snap` it
reads the layer 1:1 and refuses a layer of another size than its mask,
where the TS engine resamples (ROADMAP, 2026-11-28).

**3.4 Apply receipts, dry run, and the clip fix (agent, S).** `compo_apply`
returns, per touched layer, the bounding box, the coverage, the mean colour
and a thumbnail — the first attempt's broken layers (a mask that revealed 94%
of the head) would have been visible in the same turn. A `preview` flag
renders the touched layers and saves nothing. And a patch can clear an
optional field: accept `null`, or add an explicit unclip op.

*Landed 2026-11-25.* The reply names touched / removed layers and written
files and carries a receipt per touched layer (bounds in raster and
document space, coverage, mean colour, a mask's reveal share, bounds and
ASCII map, a thumbnail per written layer as image content). `dryRun` runs
the whole batch on a scratch copy and saves nothing; `preview` returns the
whole composite. *The open half landed 2026-11-25 (later the same day):*
`preview: "cone"` renders only the touched layers' dependency cone and
names it in the report (on the portrait 0.85 s against 1.85 s for the
document). `null` clears
an optional field, in the TS engine and the Rust mirror. The tests found
two engine defects on the way — a clip whose base had no pixel on the
rendered canvas was skipped, and `addLayer` could not create a group —
both fixed (ROADMAP, 2026-11-25).

### P1 — the human and the agent in one document

**3.5 Locks that bind, and provenance (both, S to M).** Every op that changes
a layer's pixels, mask or existence refuses a locked layer unless the batch
says otherwise. Strokes and layers carry who made them (`owner` or `agent`);
what the owner drew is protected by default. In the portrait, a rule of the
agent's cut the owner's ear outlines into dashes; with provenance the rule
would have had to ask.
*Landed 2026-11-25.* Every op passes one guard. A locked layer refuses any
op that would change its pixels, mask, placement or existence. A layer that
is the owner's — or may be — refuses to be rewritten whole: removed, pixels
replaced, mask swapped or refined by rule, stroke records replaced, a pass
run over all of it; painting onto it is never refused. Layers carry
`madeBy` and `touchedBy`, stroke records `by`: the editor stamps the
owner's at save, the ops stamp their own. A layer with no record is every
layer older than the record — all 26 of the portrait — and it is protected
too: on the portrait a batch that removes `ink-original` is refused in
1.2 s and nothing is written. `force: true` on the op is the batch saying it
meant it, and re-attributing a protected layer needs it as well. The record
is additive and takes no version (ROADMAP, 2026-11-25).

**3.6 Concurrent edits (editor, M).** Today the choice is per document:
adopt the agent's version and drop the unsaved edits, or keep the edits and
let the next save overwrite the agent's write. Reconcile per layer instead —
the agent's layers apply, the owner's unsaved layers stay, a real conflict on
one layer is named — and keep the undo history across a reload, so that an
agent's change can be rejected from the editor. This row did not exist in
the agent-side list, because the agent never meets it; the owner meets it
every session.
*Landed 2026-11-25.* The editor now three-way merges an external write
against the manifest it last read: agent-only layers and fields apply, owner-only
edits stay, different fields on one layer merge, same-field edits become a named
conflict, and two reorders become an order conflict. Pixel files are tracked too:
if the owner painted a layer in this session while an agent wrote its image or
mask, the dialog names the pixel conflict. The `外部修改` dialog keeps the
owner's choice by default, offers per-conflict `保留我的` / `采用 agent 的`, and
makes the whole sync one undo step; undo and redo carry cached pixels and given-up
session paint where available. The dev API and Tauri shell now expose a manifest-
only read and project file stats, so the watcher knows which files moved. A save
that lands under an agent batch makes `applyOps` compare and retry on the new
manifest instead of dropping the save. `test/reconcile.test.ts` has 13 pure merge
and compare-and-commit cases; the scratch editor was exercised through clean
adoption, same-field conflict, pixel conflict, undo/redo, and keep-mine autosave
(ROADMAP, 2026-11-25).


**3.7 Correction as a protocol (both, M).** A "submit correction" action
commits the correction layer as a named revision: its strokes as data, plus
an overlay image of them on the photo for the agent to read before it applies
any rule. Review marks (a region and a note) reach the agent as structured
input. The line's own merge script (`demo/portrait-merge.ts`) is the
prototype.

*2026-11-25 landed.* 图层 › 提交修正… commits a layer as a revision
(`revisions[]`: the session's strokes as data with `by: "owner"`, a note, the
open marks, and `images/revisions/<id>.png` — the strokes on the photo, the
backdrop dimmed) and saves. Review marks (`marks[]`) are dragged out with
图层 › 添加审阅标记, drawn on the canvas and listed in the 审阅标记 panel.
On the agent's surface: while a revision is unread, a rule that would rewrite
a protected layer is refused — `force` does not carry it;
`compo_revisions` (CLI `compo revisions`) lists what waits and returns each
unread overlay as an image; `read: [ids]` on `compo_apply` records the
reading; every reply carries `review`; `addMark` / `resolveMark` /
`removeMark` are the agent's half of the marks (an owner's note is answered,
never deleted). Checked through the running editor: a mark, a submission
carrying two stroke routes and a note, the refusal, the reading, and the
agent's answer and question merging back item by item. Not mirrored in the
Rust engine, like 3.5 and 3.6.

### P2 — turning the pipeline into a capability

**3.8 Tone bands as layers (both, M).** A solid-colour layer kind, so that a
flat colour with a mask is a number and not a full-size image. An op and a
command that take a source, a mask and a band count, measure the luma-to-rgb
curve, and write the bands as layers. Fifteen hand-built layers in the
portrait are this operation done by hand; with a "photo → painted portrait"
command it becomes a feature.

*2026-11-26 landed.* `kind: "solid"` with `solid.color` (format v25): a
number where a full-size PNG used to be, with a mask, a clip, opacity, fill,
a blend mode and effects like any pixel layer. The `toneBands` op takes a
source, an optional region (a layer's mask or transparency) and a band
count, measures the luminance→colour curve and writes the base plus one
clipped solid per further stop, each carrying `recipe { op, part, by,
params }`. In the editor: 图层 › 纯色…, 双击 a solid's thumbnail to
colour it, 添加图层蒙版, and 图层 › 色调分带… showing the measured
swatches before anything is written. The portrait's fifteen layers are
remade by the "photo → painted portrait" command since 2026-11-27 (the
list's closing item — see §5). A PSD import now makes a
solid of a fill layer with no outline, and 合并向下 merges one (closed
2026-11-26). Running that merge in the editor found four older defects in
it — a clip reference left pointing at a removed layer, so the saved
document was one the loader rejects; a clipped pair merged unclipped; the
lower layer's blend mode dropped; a pair inside a group merged into an empty
layer — all fixed the same day in `src/merge-down.ts` (ROADMAP, 2026-11-26).
Not mirrored in the Rust engine.

**3.9 Strokes from a direction field (both, M to L).** A stroke planner that
takes a field measured on an image (the structure tensor with an averaging
radius — on the region's own pixels), a density, a length, a palette source
and a seed; and a mode that rasterizes tens of thousands of strokes and keeps
the recipe, for the cases past the 10,000 cap. The craft score rose from 28
to 40 in the round that added the strokes; they were drawn on raw canvas
because no op planned them.

*2026-11-26 landed.* `src/paint/field-strokes.ts` — what the stroke round
measured (`demo/paint/h-strokes.ts`), as pure functions both surfaces run:
the structure tensor averaged over `radius`, on the region's own pixels
only; seeds on a jittered grid, followed along the flow until they leave the
region or stop trusting it; each stroke takes the palette colour nearest its
own mean tone (the tone-bands curve). The `fieldStrokes` op writes one layer
above the source: strokes as data through the native engine by default
(refused over 10,000), or `bake: true` — rasterized by the shared brush
engine with no cap, about 18,500 strokes in 2.3 s, the layer carrying its
recipe. In the editor, 图层 › 顺着场铺笔触… shows the plan at 100% before it
writes the bake; on an opaque source it writes the same pixels the op does.
Not mirrored in the Rust engine; the records mode is agent-only (a browser
page cannot replay records).

*2026-11-28, what it left open.* The dialog has the op's other knobs under
更多参数 and a preview that can be dragged anywhere in the picture.
`bake: 'native'` is the records' own pixels — the paint engine rasterizes
the plan's records in one pass — and the editor writes it through the
engine's wasm shell, so its file is the op's. `bake: true` stays the TS brush
engine, another rasterizer, for the recipes recorded before that day. The
engine no longer clones the layer surface for every replayed stroke: a
51,000-stroke bake went from 118.6 s to 7.4 s with the file unchanged. The
Rust `apply` still does not mirror the op: its planner leans on V8's
`atan2`, `cos` and `sin`, of which the engine has no port — two ways forward
are in that record (ROADMAP, 2026-11-28).

**3.10 Recipes, snapshots, hygiene (both, M).** A baked layer records the op,
the parameters and the seed that made it, so it can be re-run; the history
gains snapshots; a command lists and removes unreferenced assets.

*2026-11-26 landed, all three.* **Recipes**: every op that makes a layer's
pixels from its parameters alone now stamps the layer with the op as it was
given (`toneBands` and `fieldStrokes` already wrote richer ones), and
`compo recipe` / `compo_recipe` read one back as `rerun` — the batch that
makes the layer again, under a new id, with the recipe's seed. In the editor
a layer's context menu has 配方…: the record, 复制为 op, and for the two
dialogs 重新打开… — the dialog set from the recipe, writing a new layer. An
exact op re-run from its recipe gives the same pixels, byte for byte.
**Snapshots**: 设置 › 历史记录… keeps named snapshots of the whole project in
`snapshots/` — two small texts each; a file's old bytes are copied only when
something is about to replace them, and only while they still match the
stamp the snapshot took. 回到 restores and reopens, keeping the state it left
as a snapshot of its own; a file rewritten from outside the editor is
reported, never substituted. **Hygiene**: `compo prune` / `compo_prune` list
the files under `images/` no manifest field names — listing is the command,
`--delete` is a second step — and 文件 › 项目卫生… is the same list with a
button.

*2026-11-28, two of what it left open.* **The agent's batch is copy-on-write
too.** The decision moved to the shared core (`src/hygiene.ts`), and both
hands make it: every project file the op channel replaces is kept for every
snapshot that names it before it is overwritten — until then an agent's
batch cost a snapshot the files it touched, and only said so afterwards. The
editor reads the records again before it decides, and reads the index on the
first write of a document load (it was read only when the history dialog took
or restored a snapshot, so a project opened with snapshots on disk went
unprotected until then). **Mirrored in the Rust engine**: `compo-rs apply`
stamps the provenance and the recipes the TS engine stamps — the ops-parity
gate is green again — writes through the same copy-on-write, and
`compo-rs prune` / `recipe` / `snapshots` answer what the TS CLI answers
(`scripts/rust-hygiene-parity.mjs`, 15 cases). The shell's two file
commands were then run in the app itself, its dev build (ROADMAP,
2026-11-28). Still open then: 配方… showed a recipe but did not re-run a
transform in place — closed the same day (ROADMAP).

**3.11 Instances and models (both, S).** A single-instance guard in the
watcher and in the shell; the face-parse model, or a smaller one, ships with
the installer as the hard floor already requires.

*2026-11-26 instance guard landed; 2026-11-28 the model ships.*
`compo watch` keeps one live claim per resolved project in an OS-temp lock,
refuses a second live claim with the first pid and address, supports explicit
`--force` takeover, recovers dead-pid locks, and releases on a normal close.
The token keeps a pre-takeover handle from deleting the new claim. The Tauri
shell registers `tauri-plugin-single-instance` first and restores/focuses the
existing `main` window on a second launch. `test/watch-lock.test.ts` covers
six lock and lifecycle cases; `cargo check` passes. The shell's release build was
launched twice on 2026-11-30: the second exits at once without a window,
and the first is restored and focused (ROADMAP); the installed copy was not.
The model file is tracked and in the installer's resources since
2026-11-28, by the owner's decision; the editor's parse button, which could
not reach it before, runs (ROADMAP, 2026-11-28).

**3.12 The brush's options bar at a 1280 window (editor, S).** With the brush
tool active the options bar is 1522 px wide; at a 1280-px window it overflows
by 242 px and the scrollbar does not show: 「压感尺寸」 is cut at the edge, and
「v2 绘画引擎」 and 「v2 设置…」 are off-screen. Since part 1 that checkbox is
the only way back to the legacy brush, and since part 2b the manual points at
it. Make the bar fit or fold, so the engine's switch and its settings are
reachable without scrolling at any window width.

*2026-12-02 closed (ROADMAP).* `#options-bar` and `.opt-group` tightened and
enabled `flex-wrap: wrap` (`editor/src/style.css`): at 1280×720 all 11 brush
controls fit on a single 30-px row (`scrollWidth = 1280`, rightmost
「v2 设置…」 at 1191 px, clickable without scrolling); at 1024×720 and 800×600
the bar folds cleanly to two rows (50 px tall, 0 px horizontal overflow) and
the canvas viewport resizes below it.

**3.13 The Rust mirror rasterizes the stroke library (agent, S).** Through
the TS engine `setStrokes` re-materializes the layer — the PNG is the
rasterization of the stroke list — and `addStrokes` replays the appended
tail onto it. Through the Rust engine (`compo-rs apply`, and the Rust MCP)
both store the records and leave the PNG as it was, so one batch leaves two
pictures depending on the engine. Measured 2026-12-01 in the ops parity
fixture: a 120×90 layer and one appended record — the TS engine's PNG is
1847 bytes, the Rust mirror's the untouched 357. The case compares the
manifest and says so in a comment. The core is the same crate's
`paint-strokes`, which the TS engine calls; what is missing is the call from
the two op arms. Done when both engines leave the same bytes for both ops and
the fixture compares them.

*2026-12-02 closed (ROADMAP).* `engine-rs/src/apply.rs` now materializes both
ops through `paint_v2::stroke_v2_execute` and `hygiene::encode_png_kept`
(`replay_strokes_onto`), normalizing 8-bit/3-channel brush colours via shared
`normalize_brush_colors`: `setStrokes` clears to the layer PNG's dimensions and
replays all records (empty `[]` leaves the PNG untouched), `addStrokes` replays
the appended tail onto the existing PNG, and a missing `imageFile` creates a
blank canvas-sized `images/<id>.png`. `scripts/rust-ops-parity.mjs` compares
PNG bytes across both engines for locked, selected, cleared-replay, combined
`setStrokes`+`addStrokes` (with 8-bit colour), and `setStrokes []` cases — all
byte-identical.

**3.14 The Rust validator looks at revisions and marks (agent, S).**
`compo-rs validate` has no code for `revisions[]` or `marks[]`. The TS loader
(`src/loader.ts`; items 3.5 and 3.7, format 27) checks that each is well
formed and each revision's strokes by kind — below 27, the context on an
engine record — and refuses a malformed one; the Rust validator passes it, so
a torn correction is refused by one validator and accepted by the other. Done
when `validate_into` walks both with the TS rules, and the validator parity
gate has a fixture for each: a malformed revision stroke, a carried record in
a revision at 26, and a well-formed one.

*2026-12-02 closed (ROADMAP).* `engine-rs/src/validate.rs` now validates
`marks[]` and `revisions[]` (`validate_review`, `validate_revisions`,
`hand_stroke_problem`, `points_problem`) with the TS rules: shared unique ids
across marks and revisions, jailed overlay file checks, all four stroke kinds
(engine, `density`, `conv`, `stamp`), `by: "owner"`, and both the v27 context
and v28 mask-record version gates. `scripts/rust-validate-parity.mjs` adds 10
parity cases (67 → 77 passed, 0 failed); `validate.rs` adds unit test
`revisions_and_marks_match_ts_loader`; `docs/format.md` (bilingual) updated.

**3.15 The Rust mirror has the provenance gate (agent, M).** Item 3.5 landed
the gate in the TS engine (`guard` in `src/ops.ts`): a locked layer refuses
every op that would change it; a layer that is the owner's, was painted on by
them, holds their strokes — or has no record at all — refuses to be rewritten
whole (`WHOLESALE`: removeLayer, replaceImage, setStrokes, setMask, warp,
cleanMatte and the rest) without `force`; while a correction is unread,
`force` does not carry a whole rewrite; and re-attributing a protected layer
is itself a guarded act. 3.7's entry says it is not mirrored in the Rust
engine, and it still is not: the mirror reads the `locked` flag in three op
arms and nothing else. Measured 2026-12-01: `setStrokes` on a layer with no
`madeBy` is refused by TS and applied by Rust — an agent on the Rust MCP can
rewrite the owner's layers without asking. Done when every op the TS guard
refuses the Rust mirror refuses with the same message, and the ops parity
gate has a fixture per rule (`test/lock-provenance.test.ts` is the TS side's
five).

*2026-12-02 closed (ROADMAP).* `engine-rs/src/apply.rs` now runs `guard(&m,
op)` before every `apply_one` (covering both `compo-rs apply` and the Rust
MCP), mirroring `src/ops.ts` (`WHOLESALE`, `protected_why`, `read_first`,
`op_targets` with `whole: bool` and `alignLayers`/`distributeLayers`, and
re-attribution on `updateLayer`), and drops the five ad-hoc `if llocked`
blocks so `force: true` carries edits on locked layers identically.
`apply.rs` adds unit test
`guard_enforces_locks_provenance_reattribution_and_unread_revisions`;
`scripts/rust-ops-parity.mjs` adds section 3d with 19 parity checks across
both engines (locked layers, owner/touched/owner-strokes/unattributed layers,
re-attribution, and unread vs read correction revisions).

**3.16 The stroke library takes mask records (agent, S to M).** Since part
3a an engine record can say `target: "mask"` (format 28), but it travels in a
revision and in the journal only: a layer's `strokes` rasterizes the layer's
pixels, so the list, `setStrokes`, `addStrokes` and `strokePath { record:
true, target: "mask" }` refuse the record by name. Done when the list holds
both kinds and its rasterization materializes the layer's pixels and its mask
each from its own records — the TS engine's `replayStrokes` and the native
`paint-strokes --mask`, per target — both validators accept a mask record in
the list at 28 and refuse it below, and `record: true` records a mask stroke
beside the pixel ones. Its Rust half waits on 3.13.

*2026-12-02 closed (ROADMAP).* `layer.strokes` takes mask records (`target:
"mask"`) beside pixel records: the `inStrokeListProblem` /
`in_stroke_list_problem` refusals are gone from the loader, both validators
and all three ops. `strokePath { brush, target: "mask", record: true }`
records the stroke (with `by: "agent"`) into `layer.strokes` on both engines.
TS `replayStrokes` and Rust `replay_strokes_onto` split the list by
`isMaskRecord` / `is_mask_record`: pixel records materialize the layer's
`imageFile` (cleared transparent for `setStrokes`, appended for `addStrokes`),
mask records materialize `layer.mask.file` (created full-white canvas-size
when absent, reset full-white for `setStrokes, appended for `addStrokes`,
replayed through `paint-strokes --mask` / `stroke_v2_execute_mask_plane`), and
`versionToCarry` / `MASK_VERSION` take the document to 28. Both validators
accept a mask record in the list at 28 and refuse it below with "needs version
28". `scripts/rust-ops-parity.mjs` adds `record: true` on a mask stroke and
mixed pixel+mask `setStrokes` + `addStrokes`, both PNGs byte-identical across
the engines; `rust-validate-parity.mjs` 77 → 78. `docs/format.md` and the
headless-painting manual updated (bilingual).

## 4. Corrections to the agent-side list

1. Mask refinement is not missing. The editor has a full selection toolkit
   and 选择并遮住; the kernel is `src/paint/refine-mask.ts`. What is missing
   is its op — an agent gap of the kind the roadmap says must not exist.
2. The editor already renders incrementally (`editor/src/live.ts`). The full
   render on every look is the agent's cost alone.
3. Clearing a clip works in the editor. The gap is JSON only.
4. The list could not see §3.6. Concurrency is where a human's unsaved work
   meets an agent's write, and only the editor is there.

## 5. How we would know it is done

The list is closed when the replication line can be re-run through compo
instead of around it — the portrait painted from ops and editor commands,
with the bespoke toolkit reduced to parameters — and when the owner can
correct, review and reject agent work inside the editor without a merge
script. The portrait is proposed as a task-corpus card ("photo → painted
portrait"; acceptance: the calibration numbers and a cold judge), so that
each item has a real task to fail on.

*Closed on the agent surface, 2026-11-27.* `compo painted-portrait <dir>
portrait.json` and `compo_painted_portrait` lay the line out as ONE op batch
— the parse in a box round the subject, `portraitTone` (the regions and
their tones), three `fieldStrokes` layers in the tone layers' own recorded
curve, `portraitFeatures`, `portraitInk` — eleven ops, every layer with its
recipe, about 25 seconds on the demo portrait from a clean project. The
kernels are the hand-made stages' own functions (`src/paint/portrait-*.ts`),
each checked against the tracked output of the hand-made run. What is
specific to one photograph is a parameter and never a default: the parse
box, the points of jewellery, the boxes the line-art rules skip.

The card is `cases/task-corpus/portrait-painted-001`. Its numbers pass 8/8
(skin 6.28, hair 4.49, cloth 2.62 out of 255 against the hand-made 5.59 /
4.64 / 2.67). Its cold judges — four read-only readers told nothing, two a
picture, same round and form — score the op-painted portrait 60 / 56.5 / 60
(likeness / features / craft) and the hand-made baseline 66.5 / 59 / 59:
level on craft, 2.5 under on features, 6.5 under on likeness, and the same
four faults named on both pictures (the lips' lost smile, heavy eye lines,
mottled skin, a wide hard jaw). Those are the kernels' next work, not the
command's; the card says so, and that its "within 10" line was set after the
round was read.

Still open from this card: the command has no entry in the editor yet (the
owner reviews the result layer by layer, and corrects it there, but starts
the command from the CLI or the MCP tool) — the next unit.

*Closed on 2026-11-30:* 图层 › 手绘肖像… — the editor runs the same batch
through the planners the op channel uses, and commits it in one undo step
(ROADMAP).

*Closed on 2026-11-29: the likeness gap.* The owner opened the face
iteration the next day; the portrait is glazed now — the photo's own values
and colour as flat layers (`portraitGlaze`) — and the card's deliverable is
repainted: skin 0.91, hair 2.77, cloth 1.53 levels from the photo (the
hand-made 5.59 / 4.64 / 2.67), and cold readers 83–89 on likeness against
the hand-made's 64–65, judged in the same rounds. The paragraph above —
the four faults, "the kernels' next work" — is what the glaze answered.
What the readers still name, too few strokes, is the trade the owner's words
chose (ROADMAP, 2026-11-29). The command's entry in the editor is still the
next unit (closed 2026-11-30).

*Opened and first-landed on 2026-11-29: the detail stage.* The owner
pointed past the photo — clearer than the photo, by understanding, as a
second creation — and allowed the detail to be more explicit than the
photo. The eyes come first: `measurePortraitEye` reads an eye to the pixel
(`src/paint/portrait-eye.ts`), `designPortraitEye` designs its detail on
what it measured (`src/paint/portrait-eye-detail.ts`), and
`portraitDetail` lays it — as the batch's last stage over the glazed skin
(`stages.detail`, the twelfth op). The card is repainted: skin 1.09, hair
2.77, cloth 1.53 — the skin further from the photo than the glaze's 0.91,
by design. Cold readers over five rounds: likeness 85–91, no measurable
change; the first draft's lashes, four of four readers' worst, are the
worst of none in the fifth. Lips, brows and the hairline are the next
detail stages, then a 2× card (ROADMAP, 2026-11-29, late night).
