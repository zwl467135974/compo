# compo ROADMAP — a Windows Compositor

[English](ROADMAP.md) | [中文](ROADMAP.zh-CN.md)

**North star: a full-featured, lightweight, fast image editor for Windows with
Photoshop-consistent habits — a Windows Compositor.** The project file stays an
open folder agents can edit, but human editing is the product; agent-side
optimization comes last.

## What the source project teaches

Studied: [robbietilton/Compositor](https://github.com/robbietilton/Compositor)
(macOS, Swift/Metal, MIT) — README, `docs/project-format.md`,
`docs/writing-comp-files.md`, `docs/brush-performance.md`, and the source tree.

- **Format evolution is additive.** `.comp` went v1→v11 by optional fields:
  groups, opacity/blend, masks, live clipping masks, adjustment layers, folder
  opacity, guides, sampling adjustments (blur/noise), text runs. Newer versions
  are rejected loudly, never misrendered. Our `.compo` v1 already matches
  roughly their v3+v4+v7 subset.
- **The agent-write contract is small and testable**: write PNGs first, then
  atomically rename the manifest; detect change by content (manifest bytes +
  image name/size), not mtime; debounce bursts (~300ms); keep zoom/selection on
  reload; never silently replace a human's unsaved edits — ask. Our `compo
  watch` already implements the reload/debounce/last-good-render parts.
- **Interactive performance is a tiled architecture**, not heroics: 256×256
  tiles, dirty-tile-only work, continuous-tip brush sweep with optical-density
  integration for soft tips (self-intersections stay smooth), separate
  permanent-coverage and provisional-tail buffers, immutable raster snapshots
  sharing unchanged tiles on mouse-up. Benchmarks report median/p95 pointer
  update and mouse-up commit — we adopt the same methodology and metrics.
- **Feature inventory** (their README is our requirements baseline): layers &
  folders, masks (paint/fill/invert/feather, link/unlink), clipping masks,
  adjustment layers (12 kinds incl. blur/noise), layer effects (6), transform
  (non-destructive, snap, exact values), selections (marquee/lasso/wand/object/
  subject, expand/contract/feather, content-aware fill), painting (brush/
  eraser/heal/clone/blur brush), shapes & type, Camera-Raw-style filters,
  canvas/files (tabs, command palette, rulers/guides/grid, navigator, crop,
  canvas/image size, trim), PSD/PSB import, export PNG/JPEG/PDF, agent editing.

## Architecture

```
                 ┌──────────────────────────── Tauri v2 shell (Windows) ─────────────┐
                 │  WebView2 editor app                                            │
                 │   canvas viewport (GPU Canvas2D/WebGL) · panels · tools · input  │
                 │   runs the compositor core in-browser                            │
                 │                        ▲ platform shims (fs via IPC, watch)      │
                 ├────────────────────────┴────────────────────────────────────────┤
                 │  compositor core (TypeScript, dual-target)                        │
                 │   format · layer tree · blend/adjust math · tiled raster store ·  │
                 │   brush engine · history · ops                                    │
                 ├───────────────────────────────────────────────────────────────────┤
                 │  Node host (existing): CLI · MCP server · watch (SSE) · probe      │
                 └───────────────────────────────────────────────────────────────────┘
                                   document = .compo folder (manifest + images/)
```

- **One compositor core, two targets.** The engine's math (render.ts,
  adjustments.ts) already codes against the Canvas2D API — the browser has the
  same API, GPU-accelerated. Split node-only pieces (`@napi-rs/canvas`, `fs`)
  behind platform shims; the core then runs in the webview for interaction and
  in Node for CLI/MCP/probe/export. Editor output, probe output and export must
  agree bit-for-bit — that's a test, not a hope. (Photopea proves a PS-class
  editor fits this stack; Compositor's published design decisions save us the
  discovery cost.)
- **Tiled raster store from M2 on** (256×256, dirty-rect compositing,
  downsample cache for zoom-out) — porting their model, not reinventing it.
- **Format stays an open folder.** Additive optional fields whenever possible;
  semantic changes bump `version` with loud rejection. v2 lands with
  groups/clipping/effects (M3).

## Principles (acceptance gates)

1. **Photoshop-consistent habits are requirements, not niceties.** Tool keys
   (V/M/L/W/B/E/C/T…), Ctrl+T/Z/Y/J/D/S, bracket sizing, Alt-eyedropper,
   marquee add/subtract, transform-handle behavior, panels where PS users
   expect them. A milestone isn't done until the shortcut parity checklist
   passes; the map is remappable.
2. **Lightweight.** Tauri + WebView2 (no Electron), no heavyweight UI
   framework unless it pays rent, cold start measured and budgeted.
3. **Fast — measured, not felt.** Adopt their benchmark methodology (median/p95
   pointer update, mouse-up commit, plus first-paint and switch-layer timings).
   Performance work happens against failing benchmarks, not speculation.
4. **The document is the truth.** Everything the editor does round-trips
   through the validated `.compo` format; undo/history is session-only.

## Milestones

| M | Name | Ships | Acceptance highlights |
|---|------|-------|----------------------|
| M1 | Editor shell ✅ | vite+TS editor in the Tauri window; open/save `.compo`; viewport (pan/zoom/space-drag, pixel grid, fit/100%); layers panel (visibility/opacity/blend/reorder/rename/Ctrl+J); Move (V) + Transform (Ctrl+T) with handles; undo/redo; PS shortcut layer | full PS shortcut checklist for shipped tools; editor render === CLI render, bit-for-bit, on the test corpus — **achieved: 0 differing bytes on both the opaque corpus and the sunset demo** (this surfaced and fixed a real portability bug: smoothing must be enabled only when a draw resamples — Skia's high-quality kernel bled a row on identity copies where Chromium copied exactly) |
| M2 | Selections & painting | tiled raster store; brush/eraser (continuous tip, density-integrated soft edges, stroke opacity cap, provisional tail); marquee/lasso/wand selections (add/sub/feather); paint-on-mask target; fill/gradient/shape | brush benchmark: ≤5ms median update, ≤15ms mouse-up on 4K/800px brush (their ballpark); undo correctness incl. tile sharing |
| M3 ✅ | Adjustments & structure | panels with live preview for all 11 adjustment kinds (incl. new gradient map, B&W, color balance, gaussian/motion blur, noise); adjustment layers + mask painting (mask rasters save like layer pixels); groups (pass-through, opacity multiplies into children), clipping masks, layer effects (shadow/glow/stroke/overlay, CPU box-blur) — format v2 (additive) | v1 files still load; v1 readers reject v2 loudly (tested); group/clip/effects/adjustment round-trip through the CLI; group at 100% opacity is bit-identical to ungrouped. Parity note: image-layer-mask soft edges may differ ≤2/255 across GPU/CPU rasterizers (premultiplied rounding) — bounded, invisible, CLI is authoritative; unmasked corpora stay bit-identical |
| M4 | File interchange | import JPEG/PNG/WebP; PSD/PSB import (8-bit RGB subset: folders/masks/blends/fills/simple text editable, conversion report); export PNG/JPEG (quality/size preview); large-doc budgets | PSD fixture corpus round-trips; 100MP budget enforced like their limits |
| M5 | Polish & packaging | zh-CN first-class; tablet pressure & cursor overlays; rulers/guides/grid, navigator, command palette, fullscreen; NSIS installer + portable zip | cold start & memory budgets met; installer signed-ready |
| M6 | Agent re-integration (last) | conflict dialog when an agent writes while unsaved edits exist (never silent replace); content-based change detection; `writing-compo-files.md` equivalent (bilingual); MCP/ops surface refreshed; probe parity suite green | agent edits a project live in the editor with zero data loss and full predictability |

## What we already have (P0/P1)

Engine core (9 blends, 5 adjustments, masks, non-destructive transforms),
validated `.compo` v1 + atomic ops (incl. shared imports, procedural fills,
`replaceImage`), multi-region probe, `compo watch` SSE live view, Tauri shell,
27-test pixel-exact suite, field-tested against real game assets.

## Scale, honestly

Compositor is ~200 Swift files and ~100 test suites of native code. We reuse
its published architecture and carry a working TS engine, but this is a
multi-quarter build; milestones above are each shippable increments, and M1 is
the next one.
