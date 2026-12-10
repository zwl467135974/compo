# compo

[English](README.md) | [中文](README.zh-CN.md)

**An image editor that works the way you do — and the way your agents do.**

compo is a full-featured, lightweight, fast image editor with
Photoshop-consistent habits. Every document is a plain folder —
`manifest.json` + `images/` — that people edit in the desktop app and AI
agents (or your own scripts) read and write directly. The engine renders it
deterministically, a probe command returns exact pixels, and none of it needs
a GPU, a server, or a network.

![the compo editor on a real photo — the Layers panel holds a non-destructive retouch stack](docs/assets/readme/app-hero.jpg)

*The desktop editor on a real photo. The panel on the right is the entire
retouch — frequency separation, an even-out that reaches only the low layer,
dodge & burn as masked soft-light layers, a grade, a look, a caption — and
every row of it stays editable.*

## At a glance

| | |
|---|---|
| **For people** | A desktop editor with Photoshop's habits — the same layout, the same tool letters, the same shortcuts. The interface is in Chinese today. |
| **For agents** | The same document through one ops API, the CLI and an MCP server: a batch is validated as a whole, and the result is verified by pixel probes, not by a vision model. |
| **Non-destructive** | 41 adjustment kinds, 27 blend modes, Photoshop's ten layer styles, groups, layer and vector masks, clipping masks. |
| **Colour** | 16-bit and float documents edited end to end; a CMYK print pipeline with ICC soft proof. |
| **Files** | PSD/PSB import, PSD export, camera RAW, HEIC, SVG, EXR / HDR / DPX, GIF. |
| **Engine** | Pure TypeScript that runs in the browser and in Node, with a Rust mirror held to the same answers by parity gates. CPU only, works offline. |
| **Verified** | 879 tests; browser and CLI renders bit-identical; PSD import checked against 258 Photoshop-authored files. |

## What it looks like

### Retouch

![before and after — a portrait retouched: skin tone evened, the freckles kept](docs/assets/readme/sheet-retouch.jpg)

*Left is the original, right is the render of the document in the picture
above. The freckles survive on purpose: the high-frequency layer carries the
texture while the layers under it even out tone and light.*

![选择并遮住 — Select and Mask over an ML subject selection, with a red-overlay preview](docs/assets/readme/app-refine.png)

*选择并遮住 (Select and Mask) over an ML subject selection — smooth, shift
edge, contrast, feather and edge snap, previewed live over a red overlay,
applied back to the selection or baked as a layer mask.*

![the Curves dialog — a histogram and a curve per channel, next to the layer stack](docs/assets/readme/app-curves.png)

*Curves with the histogram and a curve per channel, next to the layer stack
it edits.*

### A painted portrait

![left: the photo; right: the same face as a painting — strokes in the hair, flat tones in the skin, on warm paper](docs/assets/readme/sheet-portrait.jpg)

*A photo in — this one with a line drawing — a painted portrait out.
`compo painted-portrait` runs it as one batch of 13 ops that leaves 54 layers:
each region's tone as flat layer colours under masks, strokes that follow the
hair's flow and the form of the skin, a designed detail over the eyes. No
photo pixel is copied — and the eyes, the hair and the collar stay separate
layers to repaint.*

![the same square of the photo and of the painting, at native size](docs/assets/readme/detail-portrait.jpg)

*Left the photo, right the painting — the same 430 px square of each at
native size: the lid's line and its lashes, the brows and the lips are
strokes and flat tones.*

### Cut-outs and product shots

![before and after — studio sneakers on pure white; a watch lifted off its table onto a gradient field](docs/assets/readme/sheet-cutout.jpg)

*Select Subject runs the bundled ML model on the CPU, offline; the matte is
defringed and the subject is placed on a flat white or a new background.*

### ID photos

![a snapshot, then the same portrait as an ID photo on a white, a blue and a red background](docs/assets/readme/sheet-idphoto.jpg)

*One snapshot in, three ID photos out: the subject is cut and set on the
requested background colour.*

### Covers, key visuals, listing images

![nine pieces of campaign work made in compo — covers, a café key visual, an e-commerce main image, a 618 campaign key, an editorial page, a wedding album spread, an app-store screenshot](docs/assets/readme/wall-campaign.jpg)

*Nine deliverables made in compo from stock photos: knowledge-series covers,
a café key visual and its channel crop, an e-commerce main image with
callouts, a 618 campaign key, an editorial photo-and-text page, a wedding
album spread, an app-store screenshot.*

## The agent loop

![an agent turning a photo into a key visual, one ops batch at a time](docs/assets/readme/agent-loop.gif)

*A real photo turned into a key visual: import and cover-fit, a Camera Raw
grade, a gradient scrim, the copy as text layers — then a probe that reads
the date chip back as exactly `{"r":58,"g":122,"b":90}`. Every frame is a
real `render`. (The GIF is generated by this repo:
`npx tsx scripts/make-readme-gallery.ts gif`.)*

```bash
# 1. scaffold
npx tsx src/cli.ts new demo/scene.compo --width 512 --height 512

# 2. build with one ops batch — validated as a whole, saved atomically
npx tsx src/cli.ts apply demo/scene.compo demo/ops.json

# 3. render
npx tsx src/cli.ts render demo/scene.compo -o out.png

# 4. verify objectively — no vision model needed
npx tsx src/cli.ts probe demo/scene.compo --at 256,128 --region 0,0,512,512
```

What makes the loop safe to hand a document to:

- **One batch, all or nothing.** `apply` validates the whole result before it
  saves — a bad batch changes nothing. A dry run answers with a preview of
  the result instead of writing.
- **Eyes that measure.** `probe` returns exact RGBA at points, mean / min /
  max / coverage over regions, percentiles, profiles, edges and directions.
  Alignment and colour questions never go through a vision model.
- **Locks bind agents too.** A locked layer — or one the owner may have
  painted — is refused; the error names the layer and the way out. Every
  layer records who made it.
- **Corrections are a protocol.** When the owner fixes an agent's work by
  hand, the strokes come back as a revision; `replayRevision` applies them in
  one call.
- **Two hands, one document.** The running editor merges an agent's writes
  per layer and never clobbers unsaved edits; the owner can undo a sync as
  one step.
- **Safe to retry.** Pass an `opId` with every mutating call: a timed-out
  call replays its recorded outcome and never applies twice.

![the Settings dialog, AI / MCP page — one-click connect for Claude Code, Codex, Claude Desktop and Cursor](docs/assets/readme/app-mcp.png)

*Settings › AI / MCP 接入 connects compo to Codex, Claude Desktop or Cursor
in one click (the config files are backed up before the first write), or
copies the standard JSON for any other MCP client.*

The project schema is [docs/format.md](docs/format.md); the rules an agent
follows when editing projects are [AGENTS.md](AGENTS.md). The manual is
written once and read three ways — as pages, as the in-app help
(帮助 › 操作手册, `F1`) and as generated agent skills. A worked example —
sprite-strip QA and icon variants against a shipped game's assets — is written
up in [`cases/roguelike/`](cases/roguelike/); its art is proprietary and not
distributed, so the commands run only where those assets exist locally.

```bash
npm run demo                              # build the sunset demo via the ops API
npx tsx src/cli.ts watch demo/sunset.compo  # live view; `apply` from another terminal updates it
```

## What it does

- **Painting** — a brush engine where strokes are data: pressure opacity,
  size and flow follow the pen, tilt / angle / roundness reach the tip, the
  pen's eraser end switches tools, and replaying a stroke record reproduces
  the painted pixels byte for byte. Smoothing, scatter, dual brush, texture,
  canvas grain, symmetry; eraser, blur and smudge brushes, the forward-warp
  brush, dodge / burn / sponge, colour replacement, background eraser,
  history brush, pattern stamp.
- **Retouch and repair** — spot healing (three modes), healing brush, clone
  stamp, content-aware fill / scale / move, remove subject, Liquify, Puppet
  Warp, frequency separation, clean matte (defringe).
- **A painted portrait from a photo** — `compo painted-portrait`, one command:
  the face is parsed, each region's tone becomes flat layer colours under
  masks, strokes follow the hair's flow and the form of the skin, a designed
  detail goes over the eyes. 13 ops, 54 layers, about 45 seconds on
  1424×1796 — every layer editable, no photo pixel copied.
- **Selections and masks** — marquee, lasso, wand, colour range, Select
  Subject (bundled u2net, offline), Select and Mask, feather and edge-aware
  feather, paths to and from selections, mask painting, unlinked masks.
- **Tone and colour** — 41 live, maskable adjustment kinds: Curves, Levels,
  Camera Raw with HSL mixer / grading wheels, hue-saturation, colour balance,
  selective colour, gradient map, black & white, photo filter, vibrance, the
  blur gallery (progressive / field / iris with a bokeh highlight pass /
  tilt-shift), denoise, sharpen, halftone, grain, vignette, lens correction
  and chromatic aberration.
- **Layers** — groups with pass-through, clipping masks, 27 blend modes,
  blend-if, fill opacity, Photoshop's ten layer styles (`.asl` libraries load
  straight into them), align and distribute, locks that also bind agents.
- **Type, shapes, vectors** — re-editable text runs, all fifteen Warp Text
  presets, anti-aliased shapes with live strokes, the pen tool with path
  booleans, a named path panel.
- **Deep colour and print** — 16-bit PNG / EXR / Radiance HDR / DPX documents
  composite in float and every one of the 41 adjustments evaluates
  float-direct on them; CMYK TIFF / JPEG / print-PDF export with soft proof
  and gamut warning through installed ICC profiles.
- **Files** — PSD/PSB import (live layers), streaming low-memory PSD export,
  camera RAW, HEIC, SVG, GIF in and out.
- **Automation** — every document is scriptable end to end (above): the ops
  API, `compo batch` pipelines, multi-size export, recipes that remember how a
  layer was made, history snapshots that survive the file being closed.
- **An agent that is kept honest** — per-layer provenance and locks, owner
  corrections as revisions, idempotent calls, cooperative cancellation (a
  cancelled 24 MP job stops in ≤44 ms), and a manual whose every quoted menu
  label and verify command is checked by the gate.

## Under the hood

- **Two engines, one answer.** The engine is pure TypeScript that runs in
  the browser (editor) and in Node (CLI and MCP); a Rust mirror carries the
  same ops for the native paint engine, and parity gates keep them at one
  answer (ops, refineMask, hygiene, fieldStrokes, validate). Browser and CLI
  renders are bit-identical on the corpora. A 13-step painted portrait
  matches TS pixel for pixel on 53 of 53 images — in 38.9 s against 70.9 s.
- **A paint engine built for big canvases.** The brush runs on a wasm engine
  with SIMD: an interactive frame on a 4000×3000 canvas dropped from ~15.4 ms
  to 0.38–1.93 ms; a stroke recomputes only the rectangle it touched.
- **PSD, both ways.** Import keeps live layers; export streams — a 64.77 MB
  PSD is written with zero `ArrayBuffer` growth (it was +230.2 MB) and a peak
  RSS of 632.1 MB (it was 1028.9 MB). Precision is measured against a
  258-file Photoshop-authored corpus: 228 files fall within the gate's
  tolerance (mean ≤ 1/255, p98 ≤ 8/255).
- **No prerequisites.** CPU only — no GPU, no driver, no runtime downloads,
  no external services. The ML model ships inside the installer (74.39 MiB).
- **A manual that cannot rot.** 111 pages in each language, bundled into the
  app and generated into agent skills. The gate fails when a quoted menu
  label is missing from the editor source or a page's verify command stops
  passing.
- **Lens corrections from real data** — per-lens distortion, TCA and vignetting
  from the bundled lensfun database (1250+ calibrated lenses).

## Download

**Windows 10+ x64 — no prerequisites** (no GPU, no runtime downloads, the
ML model ships inside the installer):

- `compo_0.8.1_x64-setup.exe` — NSIS installer, recommended
- `compo_0.8.1_x64_en-US.msi` — MSI for managed deployments

Grab them from the repository's **Releases** page (v0.1.0 → v0.8.1).
The two optional heavy matting models, `u2net` and `birefnet_lite` (unchanged
since v0.5.0), are attached to the **latest** release page only — older pages'
copies are removed to stay inside the hosting quota. Unpack the `.onnx` into
the install folder's `models\` directory.
Current release notes: [docs/release-notes.md](docs/release-notes.md).

## Quick start (for artists)

1. Install and launch — the file picker opens your documents.
2. Everything is where Photoshop put it: same five-region layout, same menu
   bar, same tool letters (`V` move, `B` brush, `E` eraser, `M`/`L`/`W`
   selections, `J` healing, `S` clone, `I` eyedropper, `H`/`Z` hand/zoom,
   `C` crop, `T` type, `U` shapes, `G` gradient, `R` rotate view).
3. The habits work: space-drag pans, `Ctrl+0` fits, digit keys set opacity,
   `[` `]` step brush size, `Shift`+`[`/`]` hardness, `Tab` hides the chrome,
   right-click on canvas and layers, `Ctrl+Z`/`Ctrl+Shift+Z` undo/redo,
   `Alt+Backspace` fills. `Ctrl+K` is settings; every shortcut is
   remappable there. `F1` opens the manual.
4. **Documents are folders.** "Save as" picks a new folder; the whole thing
   is portable and version-controllable. Import PSD/PSB (live layers),
   camera RAW, HEIC, SVG and plain images — and export back to PSD: image
   layers keep their name, opacity, blend mode and tight crop (transform,
   mask, clip chain and effects baked into the pixels), groups stay groups,
   and adjustment layers ride along in the merged composite.

If something feels off, check [docs/release-notes.md](docs/release-notes.md)
for the honest known-gaps list of this release.

## The pictures in this README

None of them is a mock-up. The editor screenshots were taken in the real
editor with the retouch document open; the before/after sheets, the wall and
the two GIFs are composed by `scripts/make-readme-gallery.ts` from photos
registered under `corpus/*/materials` (Pexels and Unsplash, free to use) and
from deliverables the corpus tasks recorded — each of those deliverables was
accepted by a verdict of measurements, not by an opinion. The retouch
document itself is one ops batch in that script:
`npx tsx scripts/make-readme-gallery.ts showcase <dir>` builds it to open it
in the editor. The painted portrait is the batch the task card
`cases/task-corpus/portrait-painted-001` recorded, run by the same script on
the current engine; its photo is that card's own material and is shown with
the project owner's permission.

## Development

```bash
npm install
npm run typecheck   # both targets: node (src/) and browser (editor/)
npm test            # 879 tests
npm run editor:dev  # editor in a browser (?project=demo/sunset.compo)
npm run gui         # native window (tauri dev)
npm run gui:build   # release installers (NSIS + MSI)
```

The engine stays pure TypeScript on both targets — browser and CLI renders
are verified **bit-identical** (`scripts/pixel-diff.cjs`, 0 differing bytes).
Design decisions, the full milestone ledger and the honest gap audits live
in [docs/ROADMAP.md](docs/ROADMAP.md) ([中文](docs/ROADMAP.zh-CN.md)).

## References

- **[Compositor](https://github.com/robbietilton/Compositor)** (Robby
  Tilton, MIT) — our primary reference: a free, open-source, full-featured
  image editor for macOS whose `.comp` projects (a folder of PNG layers
  plus a manifest agents can write directly) is the idea compo's `.compo`
  format follows. We keep a full local checkout of its source as the
  executable spec for Photoshop-parity behavior (see AGENTS.md); the
  ROADMAP carries a file-by-file gap audit against it.

## License

MIT
