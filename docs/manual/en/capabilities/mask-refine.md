---
id: mask-refine
kind: capability
status: done
family: selection-mask
op: refineMask,setMask
ui: `选择 › 选择并遮住…`（吸附边缘、黑白视图、像素缩放）；`图层 › 面部绘画… › 解析类别`
verify: compo probe <dir> --at x,y
ps: Photoshop's Select and Mask, Select › Modify and Select › Feather over a layer mask; the agent runs the same kernels as ops.
---
# Refine a mask: refineMask

## When to use it

A mask exists — or the layer's own transparency is the shape — and its edge is not right: too hard, speckled, a few pixels off the subject, not sitting on the image's edge. The agent's form of 选择并遮住 and of the Select › Modify commands; in the editor the same kernels run in the dialog.

## Three steps

1. Make the mask: `setMask` with any source, or let `refineMask` start from the layer's transparency
2. `refineMask` on that layer — `expand`, `smooth`, `shiftEdge`, `contrast`, `feather`, `guided`, `snap`, `invert`, applied in that order
3. Read the receipt: the mask's `reveal` and its ASCII map; then `compo probe` for exact pixels

## Parameters

- `expand` — +px grows, −px shrinks at the 128 threshold (binary; feather afterwards for a soft edge)
- `smooth` — open+close radius: speckles die, holes close
- `shiftEdge` — ±px on the soft mask; `contrast` — an S-curve gain above 1 sharpens the ramp
- `feather` — px, three box passes ≈ a gaussian
- `guided: { radius, edgeThreshold? }` — softens the boundary everywhere except across strong image edges (Sobel luma, default 120)
- `snap: { radius, edgeThreshold? }` — within the radius the outline moves onto the image edges it reaches: an overshoot is pulled back, an undershoot grown out, and nothing moves where no edge is in reach
- `setMask { id, faceParse: { from?, classes } }` — a class of a parsed photo as the mask: the parser's 19 labels by name (`skin`, `hair`, `lBrow`, `rBrow`, `lEye`, `rEye`, `lEar`, `rEar`, `nose`, `uLip`, `lLip`, `neck`, `cloth`, `earRing`, `glasses`, `necklace`, `hat`, `background`), the unions `lips` and `mouth` (the whole mouth — its inside and both lips), or a label number. The names follow the labels the model really writes (measured: 12 is the upper lip, 13 the lower, 14 the neck, 16 the cloth)

## Traps

- `guided` and `snap` read the layer's own pixels and refuse a rotated layer
- `snap` hardens the edge where it moved: feather after it, not before
- A class mask needs a parse first: `faceParse { id }` on the photo layer
- The ASCII map is 32 columns wide: a 1-pixel error is invisible in it — probe or render a crop for edges that matter
- `expand` and `shiftEdge` are two different commands: the first is binary (Select › Modify), the second keeps the soft values

## Difference from Photoshop

The same commands; the order is fixed instead of a dialog you walk through, and the edge-aware feather and the snap read the layer's own pixels rather than the composite.

## Verify

```
compo probe <dir> --at x,y
```

`refineMask` and `setMask` answer with the mask's reveal share, its bounds and an ASCII map; `compo apply --dry-run --preview` shows the result before anything is saved.
