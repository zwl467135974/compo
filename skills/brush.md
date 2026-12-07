---
name: brush
description: Add pixels, paint masks, draw freehand.
---

# Brush

**Op:** `strokePath`
**UI:** 工具栏「画笔」(B)；选项栏调大小/硬度/不透明度/流量，见过笔之后多出「压感尺寸」「压感不透明度」两个勾选框；细调在「v2 设置…」
**Photoshop:** Size, hardness and opacity as in Photoshop's brush; the default paint engine adds pressure size, flow, scatter, texture, smoothing, symmetry and presets.

## When
Add pixels, paint masks, draw freehand. On a mask it changes luminance, not colour.

## Steps
1. Pick the brush and set size and hardness
2. Drag on the canvas
3. 0 hardness for transitions, 100 for hard edges

## Traps
- Low flow builds up with every pass — count your strokes
- A stroke painted inside a selection or under lock-alpha carries both on its engine record (format 27) and replays as it was painted; a `density` record does not — a legacy stroke painted inside a selection is exact again only under the same selection
- Colour is meaningless on a mask — only luminance counts
- Pressure is followed from a pen only: a mouse or a finger paints at full pressure, and the 0.5 a browser reports for a mouse is not pen pressure; 「压感尺寸」 and 「压感不透明度」 appear in the options bar only after a pen was seen since the editor was opened
- A control set to 关 is off — a drawn curve does not apply; a curve needs a control (pen pressure, pen tilt, …)
- 「压感尺寸」 stands for 笔压力 alone: with 渐隐 or 笔倾斜 chosen in the dialog the box is clear and the size still follows that control — a clear box does not mean size dynamics are off

## Verify
```
compo probe <dir> --at 100,20
```
