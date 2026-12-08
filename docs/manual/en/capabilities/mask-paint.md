---
id: mask-paint
kind: capability
status: done
family: selection-mask
ops: setMask, setMaskSource
ui: 图层面板「在蒙版上绘画」切换按钮，选中蒙版缩略图后画笔生效
verify: compo probe <dir> --at 64,96 --at 128,96
scenario: mask-region
expect: point[0].r>200;point[0].g<40;point[1].r<30
ps: Same as painting a mask in Photoshop; the difference: an explicit panel toggle instead of implicit thumbnail targeting.
---
# Paint on a mask

## When to use it

When a mask edge is wrong and a patch needs to come back or go away. Much faster than re-cutting.

## Three steps

1. Click the mask thumbnail to target the mask
2. White paints back, black removes
3. 0-hardness for transitions, 100 for hard edges

## Parameters

No standalone parameters — use the tool options bar or the menu value.

Brush and eraser strokes on a mask paint through the paint engine (format 28): the mask is an opaque gray plane painted with the foreground colour's luma (the eraser is a black brush), with selection and symmetry honoured. Each stroke leaves an engine record carrying `target: "mask"` (replayed by `compo-rs paint-strokes <mask.png> <records.json> --mask`; committing a correction with one takes the document to 28). Canvas grain paints on a mask too — the texture shows as luma, and the record carries `grain` beside `target: "mask"` (format 30). The mixer brush on a mask paints as the plain brush. A selection too large to carry in its compressed form, and strokes while the engine is not loaded, fall back to the legacy density brush (`density` records).

## Traps

- The usual mistake is still being in pixel-paint mode
- Colour is meaningless on a mask — only luminance matters

## Difference from Photoshop

Same as painting a mask in Photoshop; the difference: an explicit panel toggle instead of implicit thumbnail targeting.

## Verify

```
compo probe <dir> --at 64,96 --at 128,96
```
