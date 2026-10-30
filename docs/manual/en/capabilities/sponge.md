---
id: sponge
kind: capability
status: done
family: basics
op: strokePath
ui: 工具栏「海绵」(O 循环 减淡→加深→海绵)
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Sponge; the difference: only one direction (increase saturation), no PS-style desaturate/saturate toggle.
---
# Sponge tool (saturation)

## When to use it

Add saturation locally without shifting hue. Deepen a sunset sky, brighten a dull UI.

## Three steps

1. Pick the sponge
2. Set flow (light by default, build up in passes)
3. Paint over the area

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- It only touches saturation — greys stay grey
- Too many passes oversaturate — start light and build up

## Difference from Photoshop

Same as Photoshop’s Sponge; the difference: only one direction (increase saturation), no PS-style desaturate/saturate toggle.

## Verify

```
compo probe <dir> --at 320,240
```
