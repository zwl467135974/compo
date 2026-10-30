---
name: transform-exact
description: When the numbers matter: UI slices, multi-size assets, reproducible offsets.
---

# Exact transform

**UI:** 编辑 › 变换精确值…，输入位置/尺寸/旋转
**Photoshop:** Same as Photoshop’s transform numeric fields; the difference: no “transform again” shortcut chain.

## When
When the numbers matter: UI slices, multi-size assets, reproducible offsets.

## Steps
1. Select the layer
2. Edit › Exact Transform…
3. Enter X/Y/width/height/rotation and confirm

## Traps
- Width/height are the layer bounds, not pixel content
- Rotation changes the bounds — re-read the values between transforms

## Verify
```
compo validate <dir>
```
