---
id: tone-bands
kind: capability
status: done
family: tone-color
tool: compo_apply
ops: addLayer, updateLayer, toneBands
ui: 图层 › 「纯色…」 and 图层 › 「色调分带…」; double-click a solid layer's thumbnail to change its colour
verify: compo probe <dir> --at x,y
ps: Photoshop has the Solid Color fill layer and Posterize as two unrelated features, and neither remembers how it was made. Here a flat tone is a number in the manifest, and the banding writes layers that carry their own measurement.
---
# Tone bands: a region's tones as solid layers

## When to use it

When a photo's shading has to become flat-colour plates — the painted look of the portrait's fifteen hand-built layers (hair 28/42/60/85/125, skin 152…216). A plate is one colour; between plates the picture blends from one measured tone to the next.

## Three steps

1. In the editor, make the region's layer active (or build a selection) and choose 图层 › 「色调分带…」
2. Pick the source layer, the region (the whole canvas, the selection, or another layer's mask / transparency) and the number of stops; the strip shows the measured colours
3. 确定. The base and one clipped layer per further stop land above the source, each carrying its recipe

As the agent, one op: `{ "op": "toneBands", "source": "photo", "id": "skin", "mask": { "layer": "skin-region", "channel": "mask" }, "bands": 6 }`.

## Parameters

- `source` is read alone at document size — a hidden reference photo serves
- `mask: { layer, channel }` limits the read: `mask` is that layer's mask, `alpha` its transparency; without it the whole canvas is the region
- `bands` (2..12) or explicit `levels`: equal-population stops that never sit closer than 6 luma levels. A region with fewer tones than asked yields fewer layers; one tone yields the base alone; a stop that measured the colour of the stop before it is dropped
- `blur` (px, default 4) is the low-pass the tones are read through — a raw luma turns skin noise into tone steps
- `clip: false` leaves the tone layers unclipped. By default they clip to the base, so painting the base's mask moves the whole set
- A flat colour on its own: `addLayer` with `kind: "solid"` and `solid.color`; `updateLayer` changes it with one number. It takes a mask, a clip, opacity, fill, a blend mode and effects like any pixel layer, and needs format v25
- Each layer carries `recipe { op, part, by, params }`: the source, the stops, the blur and the measured curve

## Traps

- The plates carry the tones, not the texture. Strokes go on top
- Two colours of one luminance (a red ribbon on a green coat) are one stop with their mean colour: measure them as separate regions
- The editor dialog needs a saved project — the masks are files in it
- A PSD export writes a solid as the pixels it stands for; a PSD import makes a solid only of a fill layer with no outline — an outlined one is still a shape layer

## Difference from Photoshop

Photoshop's Solid Color fill layer and its Posterize are separate features, and neither remembers how it was made. Here the flat tone is a number in the manifest and the band set is a measured curve written as layers, each saying what it measured.

## Verify

```
compo probe <dir> --at x,y
```

Where the tone is flat the point reads the plate's colour; between two stops it reads their blend.
