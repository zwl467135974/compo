---
id: camera-raw
kind: capability
status: done
family: tone-color
ui: 滤镜 › Camera Raw 调整…（对活动图层）
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Camera Raw filter; the difference: a subset of controls, without AI denoise or super-resolution.
---
# Camera Raw adjustments

## When to use it

When you want a camera-like grade in one pass: exposure, contrast, highlights/shadows, clarity, dehaze.

## Three steps

1. Select the pixel layer
2. Filter › Camera Raw…
3. Confirm — the values bake into pixels (it is not an adjustment layer)

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- It is destructive — duplicate the layer first
- Dehaze moves the black point hard; do not stack it with an aggressive curve

## Difference from Photoshop

Same as Photoshop’s Camera Raw filter; the difference: a subset of controls, without AI denoise or super-resolution.

## Verify

```
compo probe <dir> --at 320,240
```
