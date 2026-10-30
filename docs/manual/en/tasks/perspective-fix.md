---
id: perspective-fix
kind: task
status: done
family: filters
ui: 滤镜 › 自动 Upright 预填 → 几何校正微调 → 裁剪
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s perspective crop and Upright; the difference: no adaptive wide-angle curve constraints.
---
# Fix building perspective

## When to use it

A tower shot from below must stand vertical; wide-angle distortion must be straightened.

## Steps

1. Run Auto Upright for a starting point
2. Fine-tune perspective in Geometry
3. Crop the empty corners
4. Use lens correction for barrel distortion if needed

## Common failures

- Over-correcting widens the building
- Cropping costs resolution — start from a large enough frame

## Difference from Photoshop

Same as Photoshop’s perspective crop and Upright; the difference: no adaptive wide-angle curve constraints.

## Verify

```
compo probe <dir> --at 320,240
```
