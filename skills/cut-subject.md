---
name: cut-subject
description: Swapping backgrounds, grading only the subject, extracting an element before compositing, adding an effect to the subject without touching the backdrop.
---

# Cut out a subject

**Tool:** `compo_cut_subject`
**Op:** `setMask`
**UI:** 选择 › 选择主体 → 选择 › 选区 → 图层蒙版
**Photoshop:** Select Subject / Select and Mask

## When
Swapping backgrounds, grading only the subject, extracting an element before compositing, adding an effect to the subject without touching the backdrop.

## Steps
1. Select the layer, then **Select › Select Subject**. Wait 2–5 s for the marching ants.
2. **Select › Selection to Layer Mask**. The selection becomes a layer mask and the background turns transparent.
3. Click the mask thumbnail in the Layers panel to paint on it — white brings pixels back, black removes them. This is where hair and edges get fixed.

## Parameters
| Model | Where it runs | Cost |
|---|---|---|
| u2netp | Desktop default: 4.6 MB, local WASM, offline | Loses some hair and sheer fabric |
| u2net | Agent default (`compo cut-subject`), more accurate | 3–5× slower, more memory |
| birefnet_lite | Hair, sheer fabric, translucency | Model file must be dropped in; 30 s+ on CPU |

## Traps
- **Subject touches the edge**: coverage reads high and the canvas clips the edge. Grow the canvas by 20 px (**Image › Canvas Size**) before cutting.
- **Hair disappears**: switch to birefnet_lite, or feather the mask 1 px and paint the strands back by hand.
- **Background ghosts remain**: that is an incomplete mask, not a failed cut. Paint black on the mask — do not re-run the cut.
- **Grey fringe on the edge**: the mask is hard-edged. Feather 0.5–1 px.

## Verify
```
compo probe <dir> --subject --region 0,0,160,160
```

- `subject.coverage` should land between 0.1 and 0.9; 0 means nothing was cut,
  1 means nothing was removed
- the top-left 160×160 region's `coverage` should be near 0 (the background is
  actually gone)
- `subject.touchesEdge === true` means the subject touches the canvas — see
  the first trap
