---
name: mask-refine
description: A mask exists — or the layer's own transparency is the shape — and its edge is not right: too hard, speckled, a few pixels off the subject, not sitting on the image's edge.
---

# Refine a mask: refineMask

**Op:** `refineMask`, `setMask`
**UI:** `选择 › 选择并遮住…`（吸附边缘、黑白视图、像素缩放）；`图层 › 面部绘画… › 解析类别`
**Photoshop:** Photoshop's Select and Mask, Select › Modify and Select › Feather over a layer mask; the agent runs the same kernels as ops.

## When
A mask exists — or the layer's own transparency is the shape — and its edge is not right: too hard, speckled, a few pixels off the subject, not sitting on the image's edge. The agent's form of 选择并遮住 and of the Select › Modify commands; in the editor the same kernels run in the dialog.

## Steps
1. Make the mask: `setMask` with any source, or let `refineMask` start from the layer's transparency
2. `refineMask` on that layer — `expand`, `smooth`, `shiftEdge`, `contrast`, `feather`, `guided`, `snap`, `invert`, applied in that order
3. Read the receipt: the mask's `reveal` and its ASCII map; then `compo probe` for exact pixels

## Traps
- `guided` and `snap` read the layer's own pixels and refuse a rotated layer
- `snap` hardens the edge where it moved: feather after it, not before
- A class mask needs a parse first: `faceParse { id }` on the photo layer
- The ASCII map is 32 columns wide: a 1-pixel error is invisible in it — probe or render a crop for edges that matter
- `expand` and `shiftEdge` are two different commands: the first is binary (Select › Modify), the second keeps the soft values

## Verify
```
compo probe <dir> --at x,y
```

`refineMask` and `setMask` answer with the mask's reveal share, its bounds and an ASCII map; `compo apply --dry-run --preview` shows the result before anything is saved.
