---
name: tone-bands
description: When a photo's shading has to become flat-colour plates — the painted look of the portrait's fifteen hand-built layers (hair 28/42/60/85/125, skin 152…216).
---

# Tone bands: a region's tones as solid layers

**Tool:** `compo_apply`
**Op:** `addLayer`, ` updateLayer`, ` toneBands`
**UI:** 图层 › 「纯色…」 and 图层 › 「色调分带…」; double-click a solid layer's thumbnail to change its colour
**Photoshop:** Photoshop has the Solid Color fill layer and Posterize as two unrelated features, and neither remembers how it was made. Here a flat tone is a number in the manifest, and the banding writes layers that carry their own measurement.

## When
When a photo's shading has to become flat-colour plates — the painted look of the portrait's fifteen hand-built layers (hair 28/42/60/85/125, skin 152…216). A plate is one colour; between plates the picture blends from one measured tone to the next.

## Steps
1. In the editor, make the region's layer active (or build a selection) and choose 图层 › 「色调分带…」
2. Pick the source layer, the region (the whole canvas, the selection, or another layer's mask / transparency) and the number of stops; the strip shows the measured colours
3. 确定. The base and one clipped layer per further stop land above the source, each carrying its recipe As the agent, one op: `{ "op": "toneBands", "source": "photo", "id": "skin", "mask": { "layer": "skin-region", "channel": "mask" }, "bands": 6 }`.

## Traps
- The plates carry the tones, not the texture. Strokes go on top
- Two colours of one luminance (a red ribbon on a green coat) are one stop with their mean colour: measure them as separate regions
- The editor dialog needs a saved project — the masks are files in it
- A PSD export writes a solid as the pixels it stands for; a PSD import makes a solid only of a fill layer with no outline — an outlined one is still a shape layer

## Verify
```
compo probe <dir> --at x,y
```

Where the tone is flat the point reads the plate's colour; between two stops it reads their blend.
