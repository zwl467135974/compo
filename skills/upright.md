---
name: upright
description: A starting point instead of hand-tuning: detect vanishing points and pre-fill the geometry sliders.
---

# Auto Upright

**UI:** 滤镜 › 自动 Upright（检测透视，预填几何滑杆）…
**Photoshop:** Same as Photoshop’s Upright; the difference: one detection mode, not level/vertical/full.

## When
A starting point instead of hand-tuning: detect vanishing points and pre-fill the geometry sliders.

## Steps
1. Select the pixel layer
2. Filter › Auto Upright
3. Fine-tune the pre-filled values, then confirm

## Traps
- When detection fails the perspective is wild — undo
- It is not automatic completion, only the first step

## Verify
```
compo probe <dir> --at 320,240
```
