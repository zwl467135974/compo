---
name: geometry
description: Perspective correction for architecture, skew for scans.
---

# Geometry correction

**UI:** 滤镜 › 几何校正（活动图层）…，调透视/旋转/缩放滑杆
**Photoshop:** Same as Photoshop’s perspective correction; the difference: fewer sliders, and no adaptive wide angle.

## When
Perspective correction for architecture, skew for scans. More controllable than free transform.

## Steps
1. Select the layer
2. Filter › Geometry…
3. Drag perspective/rotation sliders with live preview

## Traps
- Corrected corners expose empty areas — crop or grow the canvas
- Auto Upright only pre-fills the sliders; you still tune them

## Verify
```
compo probe <dir> --at 320,240
```
