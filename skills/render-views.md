---
name: render-views
description: Before reading a number or writing the next op: a crop at pixel zoom, one layer alone, a mask as grey, a reference against the work.
---

# Look before you judge: render views and the linked comparison

**Tool:** `compo_render`
**UI:** `视图 › 对照图层…`（闪烁 / 擦除 / 差值）、`视图 › 网格对比…`、`视图 › 网格热图 开/关`
**Photoshop:** Photoshop's Navigator zoom, Alt+click solo, and the difference blend mode — in one call that answers with the picture; in the editor the comparison is linked to the canvas at the same zoom.

## When
Before reading a number or writing the next op: a crop at pixel zoom, one layer alone, a mask as grey, a reference against the work. "The mask looks wrong" is not a finding until the picture has been looked at — the portrait line shipped a mask that revealed 94% of the head because nobody could see it.

## Steps
1. `compo_render` with a view: `rect` and `scale` for a crop, `layers` for one layer alone, `channel: "mask"` for a mask
2. Read the image it answers with (and the summary: the rect, the layers, the path)
3. Then measure: `compo_face_grid` for where the reference and the work differ, `compo probe` for exact pixels

## Traps
- A view of the whole stack respects visibility; only the layers you name are forced visible
- `channel` views and `compo_face_grid` read layers at document resolution — a layer scaled down loses detail there; zoom with `scale`, not by exporting
- A pixel of alpha 1–3/255 can carry a garish stored colour (8-bit quantization); it contributes nothing once composited — which is why views come over a checkerboard
- Adjustments and effects make a rect view go through the full render (the summary says `full`); the crop is still exact
- 差值 against a reference with transparency leaves the work unchanged where the reference is clear

## Verify
```
compo probe <dir> --at x,y
```

The summary names the rect, the scale and the layers actually rendered; probe a point inside them when the picture and a number must agree.
