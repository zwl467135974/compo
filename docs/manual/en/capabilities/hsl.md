---
id: hsl
kind: capability
status: done
family: tone-color
op: updateLayer
ui: 图层面板「＋调」→ 色相/饱和度 或 自然饱和度
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Hue/Saturation; the difference: no preset dropdown, and range selection is done with a mask.
---
# Hue/saturation and vibrance

## When to use it

Shift hue, mute saturation, lift colour in the shadows. Vibrance is kinder to skin.

## Three steps

1. Add Hue/Saturation
2. Hue -180..180, saturation -100..100
3. Mask it when only one colour family should move

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Colorize makes hue absolute, not a shift
- Vibrance lifts low-saturation pixels first — do not use it as global saturation

## Difference from Photoshop

Same as Photoshop’s Hue/Saturation; the difference: no preset dropdown, and range selection is done with a mask.

## Verify

```
compo probe <dir> --at 320,240
```
