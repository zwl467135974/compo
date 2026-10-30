---
id: progressive-blur
kind: capability
status: done
family: filters
op: updateLayer
ui: 图层面板「＋调」→ 渐进模糊；用移动工具拖渐变线控制方向
verify: compo probe <dir> --at 320,240
ps: Photoshop uses Lens Blur or a third-party plugin for this; we have no equivalent one-shot filter.
---
# Progressive blur

## When to use it

Fake depth of field or speed: a continuous sharp-to-blurred ramp, more natural than a uniform Gaussian.

## Three steps

1. Add a Progressive Blur adjustment
2. Drag the ramp line with the move tool
3. Set the start and end blur amounts

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- The ramp direction sets the transition — reversed, it blurs the wrong side
- It is an adjustment, so it affects everything below

## Difference from Photoshop

Photoshop uses Lens Blur or a third-party plugin for this; we have no equivalent one-shot filter.

## Verify

```
compo probe <dir> --at 320,240
```
