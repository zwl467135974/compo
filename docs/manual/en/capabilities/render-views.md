---
id: render-views
kind: capability
status: done
family: basics
tool: compo_render
ui: `视图 › 对照图层…`（闪烁 / 擦除 / 差值）、`视图 › 网格对比…`、`视图 › 网格热图 开/关`
verify: compo probe <dir> --at x,y
ps: Photoshop's Navigator zoom, Alt+click solo, and the difference blend mode — in one call that answers with the picture; in the editor the comparison is linked to the canvas at the same zoom.
---
# Look before you judge: render views and the linked comparison

## When to use it

Before reading a number or writing the next op: a crop at pixel zoom, one layer alone, a mask as grey, a reference against the work. "The mask looks wrong" is not a finding until the picture has been looked at — the portrait line shipped a mask that revealed 94% of the head because nobody could see it.

## Three steps

1. `compo_render` with a view: `rect` and `scale` for a crop, `layers` for one layer alone, `channel: "mask"` for a mask
2. Read the image it answers with (and the summary: the rect, the layers, the path)
3. Then measure: `compo_face_grid` for where the reference and the work differ, `compo probe` for exact pixels

## Parameters

- `rect: [x, y, w, h]` — a document-space crop; `scale` — output px per document px: 1 and above keep pixels crisp, below 1 averages down
- `layers: ["id", …]` — those layers alone, bottom to top. A named layer shows whatever its eye icon (a hidden reference photo is the usual case); a named group brings what is inside it; a clip base outside the set is not applied
- `channel: "mask"` or `"alpha"` with exactly one layer — its mask (white = revealed) or its own transparency as grey
- `backdrop` — what shows through transparent pixels: a checkerboard by default (what you see is what the composite contributes), `none` for the raw pixels, or a flat white / black / grey
- `image: true` — any render comes back as an image, at most 1024 px a side
- `compo_face_grid` — `photoLayer` (any image layer, hidden ones too), `rect`, `layers`, `maskLayer`: per-cell ΔE and edge energy inside the mask only, the worst cells ranked with their document coordinates
- In the editor: `视图 › 对照图层…` picks the reference and the mode — 闪烁 alternates the two pictures, 擦除 shows the reference left of a green divider you drag, 差值 shows |reference − work|; `视图 › 网格对比…` draws the heat over the canvas and never into a layer

## Traps

- A view of the whole stack respects visibility; only the layers you name are forced visible
- `channel` views and `compo_face_grid` read layers at document resolution — a layer scaled down loses detail there; zoom with `scale`, not by exporting
- A pixel of alpha 1–3/255 can carry a garish stored colour (8-bit quantization); it contributes nothing once composited — which is why views come over a checkerboard
- Adjustments and effects make a rect view go through the full render (the summary says `full`); the crop is still exact
- 差值 against a reference with transparency leaves the work unchanged where the reference is clear

## Difference from Photoshop

One call answers with the picture itself; the comparison in the editor shares the canvas's zoom and pan instead of a separate window, and the reference may be a hidden layer.

## Verify

```
compo probe <dir> --at x,y
```

The summary names the rect, the scale and the layers actually rendered; probe a point inside them when the picture and a number must agree.
