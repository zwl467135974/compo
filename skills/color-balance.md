---
name: color-balance
description: Fix a cast or warm/cool the image.
---

# Colour balance and photo filter

**Op:** `updateLayer`
**UI:** 图层面板「＋调」→ 色彩平衡 / 照片滤镜
**Photoshop:** Same as Photoshop’s Colour Balance and Photo Filter; the difference: no auto correction beyond preserve-luminosity.

## When
Fix a cast or warm/cool the image. Photo Filter simulates tinted glass; Colour Balance pushes shadows, midtones and highlights separately.

## Steps
1. Add Colour Balance and push each tonal range
2. Or add Photo Filter with a colour and density
3. Keep luminosity ticked so the image does not brighten or darken

## Traps
- Colour Balance sliders are relative — two layers overshoot fast
- Photo Filter at 100 density overwhelms the original colour

## Verify
```
compo probe <dir> --at 320,240
```
