# compo

[English](README.md) | [中文](README.zh-CN.md)

**Agent-native image editor. The project file is the API.**

compo is a headless compositing engine for layered raster images. A project is a
plain folder — `manifest.json` + `images/*.png` — that both humans and AI agents
can read and write. The engine renders it deterministically; a probe command
returns exact pixels so agents can verify their own work without a vision
model. No GPU required, no server, no lock-in.

**North star: a Windows Compositor** — a full-featured, lightweight, fast image
editor with Photoshop-consistent habits. The engine and agent loop below are
the foundation; the editor is the product (M1–M6 shipped, plus the catch-up
tiers). The plan — including the 2026-10 full-tree gap audit against
Compositor and the chase order — lives in
[docs/ROADMAP.md](docs/ROADMAP.md)
([中文](docs/ROADMAP.zh-CN.md)).

```
engine (pure TS) ──┬── CLI          compo render / probe / apply / validate
                   ├── MCP server   the same calls as agent tool interfaces
                   └── editor       vite/TS in a Tauri window or any browser:
                                   paint/select/type tools + live hot-reload (watch)
```

## Why

Diffusion models generate novel pixels but cost money per call and drift in
style. Most image work — compositing, masking, color, variants, batch
derivation — is *rearranging information you already have*. That part should be
free, exact, and repeatable. compo is the editing surface for that half of the
workflow; generation models only handle what's genuinely new.

## Install

```bash
npm install
npm run typecheck
npm test
```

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

See `docs/format.md` for the project schema and `AGENTS.md` for the rules an
agent follows when editing projects.

## Demo

```bash
npm run demo    # builds demo/sunset.compo end-to-end via the ops API, renders + probes

npx tsx src/cli.ts watch demo/sunset.compo   # then edit via apply in another terminal —
                                             # the browser view updates live
npm run gui                                  # same thing in a native window (tauri dev)
```

A real-world case — sprite-strip QA and icon variants against a Phaser
roguelike's shipped assets, including two engine bugs it surfaced — lives in
[`cases/roguelike/`](cases/roguelike/).

## Status

- [x] `.compo` format v1: image layers, adjustment layers, raster masks,
      9 blend modes, non-destructive transforms (move/scale/rotate/flip)
- [x] Adjustments: exposure, levels, curves, hue-saturation, invert
      (adjustment-layer opacity = strength; masks localize adjustments)
- [x] Validate-before-render with full issue lists; atomic manifest writes
- [x] CLI: new / validate / render / probe / apply
- [x] MCP server (5 tools)
- [x] Pixel-level test suite
- [x] Field hardening: shared pixel imports (`importImage`), procedural fills
      (`fill` — masks & washes without external scripts), id-stable
      `replaceImage`, multi-region probe
- [x] Live view: `compo watch` — file-watch hot reload served to the browser
      over SSE (render timing, layer count, full issue list on mid-edit states);
      zero dependencies beyond the engine itself
- [x] Native shell: `npm run gui` — a Tauri window that spawns the watch
      server and lives on its URL (`COMPO_PROJECT=<dir>` or an argument picks
      the project). The engine stays TypeScript — the shell is lifecycle only
- [x] M1 editor shell — vite+TS editor (no framework) in the Tauri window:
      viewport (zoom/pan/space-drag, pixel grid, checkerboard), layers panel
      (visibility/opacity/blend/reorder/rename/Ctrl+J), Move + Transform
      (Ctrl+T incl. Ctrl-drag-corner free distortion — perspective or
      two-triangle folded warp, ported from Compositor's DistortWarp),
      undo/redo, PS keymap; browser and CLI renders verified
      bit-identical (`scripts/pixel-diff.cjs` over `cases/parity-opaque.compo`
      and the sunset demo — 0 differing bytes)
- [x] PS-parity UI pass (2026-10-14): menu bar (文件/编辑/图像/图层/选择/视图/
      设置), right-click menus on canvas and layers, Delete clears selection
      pixels (never deletes a layer), Ctrl+N new document / Ctrl+Shift+N new
      layer, Ctrl+K settings hub, Ctrl+Shift+P command palette, digit keys
      set tool opacity, marquee Shift=square / Alt=center-out with the four
      boolean buttons in the options bar, Tab hides chrome and F cycles
      screen modes, [ ] steps the PS preset ladder with Shift+[ ] hardness,
      option fields are scrubbable and double-click-to-type, eyedropper (I) /
      hand (H) / zoom (Z) / crop (C) tools fill their PS toolbar slots,
      Alt+click a layer row toggles its clipping mask
- [x] M2 selections & painting: pressure-sensitive brush/eraser (smoothing,
      soft-edge density), blur / smudge / liquify (forward-warp) brushes,
      marquee/ellipse/lasso/poly-lasso/wand with Shift-add/Alt-subtract,
      feather/expand/contract, color-range select, gradient tool, floating
      selection, paint-on-mask target, fill/shape one-shots — every gesture
      one undo entry
- [x] M3 adjustments & structure (formats v2–v4): 20 adjustment kinds with
      live preview dialogs, mask painting, pass-through groups, clipping
      masks, group masks (v3), live masks — a layer gated by another
      layer's pixels (v4) — and 9 of Photoshop's 10 layer effects
      (pattern overlay pending pattern parsing)
- [x] M4 file interchange: import images + SVG + PSD/PSB (PSD via ag-psd —
      text layers arrive as editable TextSpec, solid fill layers as
      re-colorable shape layers, adjustment layers as live compo
      adjustments; PSB via a hand-rolled zero-dependency 8BPB
      reader through the same converter) + camera RAW (LibRaw: CR2/CR3/NEF/ARW/DNG/…)
      + HEIC (libheif) — RAW/HEIC decode via lazy wasm and land as PNG layers,
      bit-identical across browser/CLI; conversion report for PSD; export
      PNG/JPEG/PDF with quality/size preview
- [x] M5 polish: tablet pressure, rulers + draggable guides (persisted as
      `guides[]`), navigator minimap, Ctrl+K command palette, fullscreen,
      NSIS/portable packaging via `npm run gui:build`
- [x] M6 agent re-integration: the open editor adopts external agent writes
      live, and asks instead of ever silently replacing unsaved human edits;
      write-side contract in [docs/writing-compo-files.md](docs/writing-compo-files.md)
- [x] Catch-up tiers vs Compositor (2026-10 audit): type tool (re-editable
      TextSpec runs), clone stamp + spot healing, object/subject select with
      guided-matte refinement (edge-aligned, hair-aware), content-aware fill
      (multi-scale PatchMatch — a TS
      port of the reference's own C engine), smart-filter Camera Raw panel,
      direct pixel filters, multi-tab projects, multi-layer transform,
      canvas view rotation, editable shape layers, PDF export — the full
      ledger and the honest remaining-gap audit (deep color, GPU, ML,
      Camera Raw depth, PSD depth) live in the ROADMAP

## References

- **[Compositor](https://github.com/robbietilton/Compositor)** (Robby Tilton, MIT) —
  our primary reference. A free, open-source, full-featured image editor for macOS.
  Its `.comp` projects — a folder of PNG layers plus a manifest that AI agents can
  write directly, with open projects updating live — is the idea compo's `.compo`
  format follows. We also mirror its safety stance (validate everything before
  render, report every issue at once), its layer vocabulary (adjustment layers,
  masks, blend modes, non-destructive transforms), and its file-watch
  live-update model — which our `watch` server and the editor's
  external-write adoption follow. Since 2026-10 we keep a full local checkout
  of its source as the executable spec for Photoshop-parity behavior (see
  AGENTS.md); the ROADMAP carries a file-by-file gap audit against it.

## License

MIT
