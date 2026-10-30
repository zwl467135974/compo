---
name: dodge-burn
description: Sculpt with local light: portrait volume, guiding the eye in a landscape.
---

# Dodge and burn

**UI:** 工具栏「减淡」(O) / 「加深」(Shift+O)，选项栏调范围与曝光
**Photoshop:** Same as Photoshop’s Dodge and Burn; the difference: no “protect tones” switch.

## When
Sculpt with local light: portrait volume, guiding the eye in a landscape. The lightweight alternative to neutral-grey or double-curve dodge and burn.

## Steps
1. Pick Dodge with midtones or highlights
2. Low exposure (5–10%), many passes
3. Burn the same way with the shadow range

## Traps
- High exposure clips to pure white/black
- Painting on the pixel layer is destructive — duplicate first

## Verify
```
compo probe <dir> --at 320,240
```
