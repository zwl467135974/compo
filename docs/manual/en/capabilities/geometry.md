---
id: geometry
kind: capability
status: done
family: filters
ui: 滤镜 › 几何校正（活动图层）…，调透视/旋转/缩放滑杆
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s perspective correction; the difference: fewer sliders, and no adaptive wide angle.
---
# Geometry correction

## When to use it

Perspective correction for architecture, skew for scans. More controllable than free transform.

## Three steps

1. Select the layer
2. Filter › Geometry…
3. Drag perspective/rotation sliders with live preview

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Corrected corners expose empty areas — crop or grow the canvas
- Auto Upright only pre-fills the sliders; you still tune them

## Difference from Photoshop

Same as Photoshop’s perspective correction; the difference: fewer sliders, and no adaptive wide angle.

## Verify

```
compo probe <dir> --at 320,240
```
