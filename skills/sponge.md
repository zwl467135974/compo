---
name: sponge
description: Add saturation locally without shifting hue.
---

# Sponge tool (saturation)

**Op:** `strokePath`
**UI:** 工具栏「海绵」(O 循环 减淡→加深→海绵)
**Photoshop:** Same as Photoshop’s Sponge; the difference: only one direction (increase saturation), no PS-style desaturate/saturate toggle.

## When
Add saturation locally without shifting hue. Deepen a sunset sky, brighten a dull UI.

## Steps
1. Pick the sponge
2. Set flow (light by default, build up in passes)
3. Paint over the area

## Traps
- It only touches saturation — greys stay grey
- Too many passes oversaturate — start light and build up

## Verify
```
compo probe <dir> --at 320,240
```
