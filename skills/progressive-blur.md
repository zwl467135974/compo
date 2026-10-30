---
name: progressive-blur
description: Fake depth of field or speed: a continuous sharp-to-blurred ramp, more natural than a uniform Gaussian.
---

# Progressive blur

**Op:** `updateLayer`
**UI:** 图层面板「＋调」→ 渐进模糊；用移动工具拖渐变线控制方向
**Photoshop:** Photoshop uses Lens Blur or a third-party plugin for this; we have no equivalent one-shot filter.

## When
Fake depth of field or speed: a continuous sharp-to-blurred ramp, more natural than a uniform Gaussian.

## Steps
1. Add a Progressive Blur adjustment
2. Drag the ramp line with the move tool
3. Set the start and end blur amounts

## Traps
- The ramp direction sets the transition — reversed, it blurs the wrong side
- It is an adjustment, so it affects everything below

## Verify
```
compo probe <dir> --at 320,240
```
