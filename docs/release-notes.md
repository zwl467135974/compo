# Release notes

## v0.2.0 (2026-10-29) — the PS-parity push

Everything below landed since v0.1.0 (2026-10-14), each verified against
Photoshop behaviour and probe-tested:

- **The 2026-10-26..28 campaign**: history panel (every step listed, click
  any step to jump), text re-raster at the transformed resolution
  (scaling type stays crisp), the vector pen with real curves + anchor
  editing + path shape layers + text on a path, paragraph layout,
  align/distribute by ink bounds, line strokes, crop ratios, RGB
  dispersion, Channel Pack, PDF import (each page a layer), GIF layers
  with the frame timeline, Lens Effects (CPU cut), PSD export carrying
  live adjustment layers.
- **New tools**: color replacement brush (tolerance, contiguous/
  discontiguous, hue/saturation/color/luminosity modes — W3C non-separable
  blends), history brush (pick any snapshot in the history panel, aligned
  stamp), path / direct selection (A — marquee anchors, convert smooth↔
  corner, delete segment), and the full liquify panel: dense mesh with
  forward-warp, push-left, twirl CW/CCW, pucker, bloat, reconstruct,
  smooth, freeze/thaw — replayable, same math as the op.
- **Text**: all fifteen Photoshop warp presets (bend + horizontal/vertical
  distortion, format v9), per-run styling inline (style a selection —
  font/colour/size per run survive re-edit and wrap), underline/strikethrough.
- **Lens corrections**: the lensfun database (1253 lenses) — distortion,
  lateral CA and vignetting calibrated per lens/focal; 滤镜 › 镜头校正
  picks the profile, or the `applyLensProfile` op does it headless.
- **Editor completeness**: mask unlink with independent placement (the
  layers-panel mask strip + chain toggle), fill-opacity field, layer locks
  (🔒, advisory to ops), animation-frame reorder, gradient presets for
  both the gradient tool and gradient map (built-in ramps + custom),
  alpha-accurate auto-select picking, scaled export for PDF/CMYK/GIF
  (float-space resample for deep documents).
- **Agent surface**: the same features as ops — `strokePath` now covers the
  whole stamp family (clone with `source`, color-replace, history stamp)
  and can target a layer's mask; `paintGradient` takes multi-stop ramps;
  `liquify` and `applyLensProfile` are first-class ops; every op stays
  atomic (a bad batch changes nothing).
- **PSD import**: now measured against 258 Adobe-authored oracle files —
  222 (86%) match the stored composite within the gate (mean ≤1.0,
  p98 ≤8/255). The stragglers: bevel/contour/satin effects, non-RGB
  adjustment modes, smart-filter masks, styled-text rendering.

Known gaps: no panel docking; layer effects on deep (16-bit/EXR) documents
still quantize through 8 bits (PIZ/PXR/B44 and tiled/multipart EXR are
rejected loudly); PSD import — the four buckets above (36/258 files);
GPU brush acceleration is experimental and off by default; vector shape
editing is foundation-level next to PS's full vector stack; installers
are unsigned, so SmartScreen will warn on first run.

| artifact | platform |
|---|---|
| `compo_0.2.0_x64_en-US.msi` / `.exe` (NSIS) | Windows 10+ x64, no prerequisites |

## v0.1.0 (2026-10-14) — first desktop release

The first build handed to working artists. What's inside:

- **Engine**: layered compositor with 20 adjustment kinds (live, re-editable,
  maskable), Photoshop-consistent blend modes, deep color (16-bit PNG / EXR /
  Radiance HDR documents), ML subject select (bundled u2netp — no downloads),
  content-aware fill, three-mode spot healing, clone/heal stamps, blur/smudge/
  liquify brushes, selections with feather/expand/contract/color-range.
- **Print**: full CMYK pipeline on CPU — soft proof (校样颜色 / 溢色警告)
  with installed ICC profiles, ink probe, CMYK TIFF / Adobe CMYK JPEG /
  print PDF export.
- **UI**: Photoshop muscle memory — five-region layout, menu bar, right-click
  menus, the PS keymap (remappable in 设置 › 快捷键), digit-key opacity,
  marquee constrain/center, Tab/F screen modes, eyedropper/hand/zoom/crop
  tools. Everything runs CPU-only; GPU brush acceleration exists but is
  **off by default** (设置 › 性能, experimental).
- **Agent-native**: the same document folder is scriptable end to end —
  `compo` CLI + MCP server, atomic ops, exact pixel probing.

Known gaps to set expectations: no History panel (Ctrl+Z / Ctrl+Shift+Z
step undo/redo), no panel docking, no crop presets, text/shape layers are
simpler than PS's. Documents are **folders** (`manifest.json` + `images/`) —
save-as picks a new folder.

| artifact | platform |
|---|---|
| `compo_0.1.0_x64_en-US.msi` / `.exe` (NSIS) | Windows 10+ x64, no prerequisites |
