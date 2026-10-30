---
id: dodge-burn
kind: capability
status: done
family: retouch
ui: 工具栏「减淡」(O) / 「加深」(Shift+O)，选项栏调范围与曝光
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Dodge and Burn; the difference: no “protect tones” switch.
---
# Dodge and burn

## When to use it

Sculpt with local light: portrait volume, guiding the eye in a landscape. The lightweight alternative to neutral-grey or double-curve dodge and burn.

## Three steps

1. Pick Dodge with midtones or highlights
2. Low exposure (5–10%), many passes
3. Burn the same way with the shadow range

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- High exposure clips to pure white/black
- Painting on the pixel layer is destructive — duplicate first

## Difference from Photoshop

Same as Photoshop’s Dodge and Burn; the difference: no “protect tones” switch.

## Verify

```
compo probe <dir> --at 320,240
```
