---
id: upright
kind: capability
status: done
family: filters
ui: 滤镜 › 自动 Upright（检测透视，预填几何滑杆）…
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Upright; the difference: one detection mode, not level/vertical/full.
---
# Auto Upright

## When to use it

A starting point instead of hand-tuning: detect vanishing points and pre-fill the geometry sliders.

## Three steps

1. Select the pixel layer
2. Filter › Auto Upright
3. Fine-tune the pre-filled values, then confirm

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- When detection fails the perspective is wild — undo
- It is not automatic completion, only the first step

## Difference from Photoshop

Same as Photoshop’s Upright; the difference: one detection mode, not level/vertical/full.

## Verify

```
compo probe <dir> --at 320,240
```
