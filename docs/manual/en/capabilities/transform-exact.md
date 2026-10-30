---
id: transform-exact
kind: capability
status: done
family: filters
ui: 编辑 › 变换精确值…，输入位置/尺寸/旋转
verify: compo validate <dir>
ps: Same as Photoshop’s transform numeric fields; the difference: no “transform again” shortcut chain.
---
# Exact transform

## When to use it

When the numbers matter: UI slices, multi-size assets, reproducible offsets.

## Three steps

1. Select the layer
2. Edit › Exact Transform…
3. Enter X/Y/width/height/rotation and confirm

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Width/height are the layer bounds, not pixel content
- Rotation changes the bounds — re-read the values between transforms

## Difference from Photoshop

Same as Photoshop’s transform numeric fields; the difference: no “transform again” shortcut chain.

## Verify

```
compo validate <dir>
```
