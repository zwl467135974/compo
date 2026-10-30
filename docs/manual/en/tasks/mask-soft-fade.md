---
id: mask-soft-fade
kind: task
status: done
family: selection-mask
ui: 选择 › 选区 → 图层蒙版 → 渐变工具在蒙版上拉黑白
verify: compo probe <dir> --region 0,200,80,80
ps: Same as a mask gradient in Photoshop; the difference: no on-canvas gradient preview — look after releasing.
---
# Fade with a mask

## When to use it

Blend an image edge into a background, stitch a long image, create a fade. Reversible, unlike the eraser.

## Steps

1. Add an all-white mask
2. Pick the gradient tool, black to white
3. Drag from the edge inward on the mask
4. Drag again for a softer result

## Common failures

- A gradient on pixels is irreversible — confirm the mask is targeted
- Reversed black/white makes the middle transparent

## Difference from Photoshop

Same as a mask gradient in Photoshop; the difference: no on-canvas gradient preview — look after releasing.

## Verify

```
compo probe <dir> --region 0,200,80,80
```
