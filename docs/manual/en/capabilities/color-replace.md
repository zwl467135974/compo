---
id: color-replace
kind: capability
status: done
family: basics
op: strokePath
ui: 工具栏「颜色替换」(Shift+B)；选项栏调限制与容差
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Colour Replacement tool; the difference: no contiguous/discontiguous/edges choice — contiguous by default.
---
# Colour replacement tool

## When to use it

Recolour one family of similar colours to the foreground while keeping the shading. Clothing swaps, UI accent changes.

## Three steps

1. Pick the tool and set the foreground colour
2. Set tolerance in the options bar (conservative by default)
3. Paint over the colour to replace

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Too much tolerance bleeds into neighbouring colours — start small
- It keeps luminosity and swaps hue/saturation, so pure black or white barely moves

## Difference from Photoshop

Same as Photoshop’s Colour Replacement tool; the difference: no contiguous/discontiguous/edges choice — contiguous by default.

## Verify

```
compo probe <dir> --at 320,240
```
