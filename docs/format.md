# The `.compo` project format — version 1

[English](format.md) | [中文](format.zh-CN.md)

A `.compo` project is a **directory**:

```
scene.compo/
  manifest.json          ← the whole document (layers, order, settings)
  images/
    <layerId>.png        ← layer pixels (straight RGBA8)
    <layerId>.mask.png   ← optional raster masks (grayscale)
```

Everything except pixels lives in the manifest. Agents edit the manifest;
pixels arrive as PNG files (generated, imported, or exported from other tools).

## manifest.json

```jsonc
{
  "format": "compo-project",
  "version": 1,
  "canvas": { "width": 512, "height": 512 },
  "layers": [ /* bottom-to-top */ ]
}
```

### Layer record

```jsonc
{
  "id": "sun",                       // unique, stable — agents reference layers by id
  "name": "Sun glow",                // optional, human-facing
  "kind": "image",                   // "image" | "adjustment"

  // image layers:
  "imageFile": "images/sun.png",     // relative to project root, forward slashes
  "transform": {                     // optional; any field may be omitted
    "x": 176, "y": 96,               // top-left of the layer rect, pre-rotation (default 0, 0)
    "width": 160, "height": 160,     // placement size (default = source's natural size)
    "rotation": 0,                   // clockwise degrees around the rect center
    "flipX": false, "flipY": false
  },

  // adjustment layers (no imageFile):
  "adjustment": { "type": "exposure", "exposure": -1.4 },

  "visible": true,                   // default true
  "opacity": 1,                      // 0..1; on adjustment layers = adjustment strength
  "blendMode": "screen",             // see below; "normal" on adjustment layers
  "mask": {                          // optional, both kinds
    "file": "images/sun.mask.png",
    "enabled": true,
    "linked": true                   // v1: masks always follow the layer transform
  }
}
```

### Semantics

**Order.** `layers[0]` is the bottom. Adjustment layers remap everything
composited *below* them inside the document.

**Transforms are non-destructive.** Source PNGs are never modified; the
transform places them in document space. Scale up today, scale back down
tomorrow — full resolution survives.

**Masks.** Grayscale; **white = reveal, black = hide** (luma → alpha).
Image-layer masks are *linked*: they follow the layer transform exactly.
Adjustment-layer masks stretch to the full canvas — a mask and the canvas
disagreeing on size is a silent bug agents shouldn't have to debug.

**Blend modes.** `normal · multiply · screen · overlay · darken · lighten ·
difference · color-dodge · color-burn` — standard separable math, same results
as the SVG/canvas compositing spec.

**Adjustments.**

| type | fields | ranges |
|------|--------|--------|
| `exposure` | `exposure` (stops) | −10..10 |
| `levels` | `inBlack`, `inWhite`, `gamma`, `outBlack`, `outWhite` | 0..254 / 1..255 / 0.01..10 / 0..255 / 0..255 |
| `curves` | `points: [{x,y}]` | 2..32 points, x/y 0..255, piecewise-linear in x |
| `hue-saturation` | `hue`, `saturation`, `lightness` | ±180° / ±100 / ±100 (HSL) |
| `invert` | — | — |

Adjustments remap color only — **alpha is never touched**. With
`opacity < 1` the result mixes with the source:
`out = src + (adjusted − src) · strength`.

**Color space.** sRGB throughout, straight (non-premultiplied) RGBA8.

### Limits

| limit | value |
|---|---|
| canvas side | 30,000 px |
| layers | 10,000 |
| manifest size | 4 MiB |
| curve points | 32 |

## Safety model

- **Validate before anything.** Loaders reject invalid structure, out-of-range
  values, missing assets, absolute paths, and `..` traversal — with *every*
  issue in one list, not the first.
- **Atomic writes.** Mutation goes through ops (`compo apply` / MCP
  `compo_apply`): ops apply to an in-memory copy, the result is fully
  re-validated, then `manifest.json` is replaced via tmp + rename. A failed
  batch never touches disk.
- **Path jail.** All file references are project-relative and resolved against
  the project root; nothing escapes it.

## Versioning

Additive optional fields keep version 1. Semantic changes bump `version`;
readers reject newer versions loudly rather than misrender.
