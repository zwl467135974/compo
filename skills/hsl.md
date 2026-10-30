---
name: hsl
description: Shift hue, mute saturation, lift colour in the shadows.
---

# Hue/saturation and vibrance

**Op:** `updateLayer`
**UI:** 图层面板「＋调」→ 色相/饱和度 或 自然饱和度
**Photoshop:** Same as Photoshop’s Hue/Saturation; the difference: no preset dropdown, and range selection is done with a mask.

## When
Shift hue, mute saturation, lift colour in the shadows. Vibrance is kinder to skin.

## Steps
1. Add Hue/Saturation
2. Hue -180..180, saturation -100..100
3. Mask it when only one colour family should move

## Traps
- Colorize makes hue absolute, not a shift
- Vibrance lifts low-saturation pixels first — do not use it as global saturation

## Verify
```
compo probe <dir> --at 320,240
```
