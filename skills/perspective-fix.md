---
name: perspective-fix
description: A tower shot from below must stand vertical; wide-angle distortion must be straightened.
---

# Fix building perspective

**UI:** 滤镜 › 自动 Upright 预填 → 几何校正微调 → 裁剪
**Photoshop:** Same as Photoshop’s perspective crop and Upright; the difference: no adaptive wide-angle curve constraints.

## When
A tower shot from below must stand vertical; wide-angle distortion must be straightened.

## Steps
1. Run Auto Upright for a starting point
2. Fine-tune perspective in Geometry
3. Crop the empty corners
4. Use lens correction for barrel distortion if needed

## Traps
- Over-correcting widens the building
- Cropping costs resolution — start from a large enough frame

## Verify
```
compo probe <dir> --at 320,240
```
