# compo

[English](README.md) | [中文](README.zh-CN.md)

**An image editor that works the way you do — and the way your scripts do.**

compo is a full-featured, lightweight, fast image editor with
Photoshop-consistent habits. Every document is a plain folder —
`manifest.json` + `images/*.png` — that humans edit in the desktop app and
AI agents (or your own scripts) can read and write directly. The engine
renders it deterministically, a probe command returns exact pixels, and none
of it needs a GPU, a server, or a network.

```
engine (pure TS) ──┬── desktop app   Photoshop-habit editor in a native window
                   ├── CLI           compo render / probe / apply / export-psd
                   └── MCP server    the same calls as agent tool interfaces
```

## Download

**Windows 10+ x64 — no prerequisites** (no GPU, no runtime downloads, the
ML model ships inside the installer):

- `compo_0.1.0_x64-setup.exe` — NSIS installer, recommended
- `compo_0.1.0_x64_en-US.msi` — MSI for managed deployments

Grab them from the repository's **Releases** page (`v0.1.0` and later).
Current release notes: [docs/release-notes.md](docs/release-notes.md).

## Quick start (for artists)

1. Install and launch — the file picker opens your documents.
2. Everything is where Photoshop put it: same five-region layout, same menu
   bar, same tool letters (`V` move, `B` brush, `E` eraser, `M`/`L`/`W`
   selections, `J` healing, `S` clone, `I` eyedropper, `H`/`Z` hand/zoom,
   `C` crop, `T` type, `U` shapes, `G` gradient, `R` rotate view).
3. The habits work: space-drag pans, `Ctrl+0` fits, digit keys set opacity,
   `[` `]` step brush size, `Shift`[`]` hardness, `Tab` hides the chrome,
   right-click on canvas and layers, `Ctrl+Z`/`Ctrl+Shift+Z` undo/redo,
   `Alt+Backspace` fills. `Ctrl+K` is settings; every shortcut is
   remappable there.
4. **Documents are folders.** "Save as" picks a new folder; the whole thing
   is portable and version-controllable. Import PSD/PSB (live layers),
   camera RAW, HEIC, SVG and plain images — and export back to PSD: image
   layers keep their name, opacity, blend mode and tight crop (transform,
   mask, clip chain and effects baked into the pixels), groups stay groups,
   and adjustment layers ride along in the merged composite.

If something feels off, check [docs/release-notes.md](docs/release-notes.md)
for the honest known-gaps list of this release.

## What it does

- **Editing** — pressure brush/eraser (smoothing, soft-edge density),
  blur/smudge/warp brushes, color replacement (four blend modes,
  contiguous/discontiguous, background-swatch sampling), history brush
  (paint from any history state), three-mode spot healing + clone stamp,
  content-aware fill, marquee/ellipse/lasso/poly-lasso/wand selections
  (feather, expand, contract, color range), ML subject select (bundled
  model — offline), multi-stop gradients with transparent stops, shapes,
  re-editable text runs (per-run styling, underline/strikethrough, all
  fifteen Warp Text presets), crop, free transform incl. corner-distort
  warp.
- **Retouch engines** — Liquify (滤镜 › 液化): the full Photoshop tool
  strip (forward warp, twirl, pucker/bloat, push-left, reconstruct,
  smooth, freeze) over a dense displacement field with replayable
  strokes; per-lens profile correction from the bundled lensfun database
  (1250+ calibrated lenses — distortion, TCA, vignetting).
- **Non-destructive color** — 20 live, maskable adjustment kinds (exposure,
  curves, Camera Raw with HSL mixer / grading wheels / parametric curve,
  progressive blur, …) at layer opacity = strength; pass-through groups,
  clipping masks, live masks, layer locks, 9 of Photoshop's 10 layer
  effects; path/pen shapes with anchor-level editing (path + direct
  selection tools).
- **Print** — a full CMYK pipeline on CPU: soft proof (校样颜色 / 溢色警告)
  through installed ICC profiles, ink probing, CMYK TIFF / Adobe CMYK
  JPEG / print-PDF export. Media-relative colorimetric, like Photoshop's
  default.
- **Deep color** — 16-bit PNG / EXR / Radiance HDR documents composite in
  float; `.hdr` reads *and* writes.
- **Automation** — every document is scriptable end to end (below), and the
  open editor adopts external writes live without clobbering unsaved edits.

## The agent loop

```bash
# 1. scaffold
npx tsx src/cli.ts new demo/scene.compo --width 512 --height 512

# 2. build/compose with one ops batch (atomically validated + saved)
npx tsx src/cli.ts apply demo/scene.compo demo/ops.json

# 3. render
npx tsx src/cli.ts render demo/scene.compo -o out.png

# 4. verify objectively — no vision model needed
npx tsx src/cli.ts probe demo/scene.compo --at 256,128 --region 0,0,512,512
```

The project schema is [docs/format.md](docs/format.md); the rules an agent
follows when editing projects are [AGENTS.md](AGENTS.md). A worked example —
sprite-strip QA and icon variants against a shipped game's assets — lives in
[`cases/roguelike/`](cases/roguelike/).

```bash
npm run demo                              # build the sunset demo via the ops API
npx tsx src/cli.ts watch demo/sunset.compo  # live view; `apply` from another terminal updates it
```

## Development

```bash
npm install
npm run typecheck   # both targets: node (src/) and browser (editor/)
npm test            # 158 tests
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
