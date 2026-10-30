---
name: depth-blur
description: Give a flat phone photo a large-sensor look: sharp near, soft far, with a continuous ramp.
---

# Fake depth of field

**UI:** 图层面板「＋调」→ 渐进模糊；移动工具拖渐变线
**Photoshop:** Photoshop uses Lens Blur with a depth map; the difference: ours is a linear ramp, not real depth.

## When
Give a flat phone photo a large-sensor look: sharp near, soft far, with a continuous ramp.

## Steps
1. Add a Progressive Blur adjustment
2. Drag the ramp to set the sharp/soft boundary
3. Set start and end blur amounts
4. Protect the subject edge with a mask

## Traps
- A reversed ramp blurs the subject
- Blurring everything is not depth of field — it is just out of focus

## Verify
```
compo probe <dir> --at 320,240
```
