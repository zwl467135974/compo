---
id: color-balance
kind: capability
status: done
family: tone-color
op: updateLayer
ui: 图层面板「＋调」→ 色彩平衡 / 照片滤镜
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Colour Balance and Photo Filter; the difference: no auto correction beyond preserve-luminosity.
---
# Colour balance and photo filter

## When to use it

Fix a cast or warm/cool the image. Photo Filter simulates tinted glass; Colour Balance pushes shadows, midtones and highlights separately.

## Three steps

1. Add Colour Balance and push each tonal range
2. Or add Photo Filter with a colour and density
3. Keep luminosity ticked so the image does not brighten or darken

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Colour Balance sliders are relative — two layers overshoot fast
- Photo Filter at 100 density overwhelms the original colour

## Difference from Photoshop

Same as Photoshop’s Colour Balance and Photo Filter; the difference: no auto correction beyond preserve-luminosity.

## Verify

```
compo probe <dir> --at 320,240
```
