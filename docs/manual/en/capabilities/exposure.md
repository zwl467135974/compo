---
id: exposure
kind: capability
status: done
family: tone-color
op: updateLayer
ui: 图层面板「＋调」→ 曝光
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s Exposure; the difference: offset and gamma live in the same panel, as in PS.
---
# Exposure

## When to use it

Rescuing an over- or under-exposed frame in stops — more direct than curves.

## Three steps

1. Add an Exposure adjustment
2. Drag exposure in stops, -10..10
3. Use offset/gamma for the black point if needed

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Exposure multiplies linearly; highlights clip first
- Mask it to the subject instead of the whole frame

## Difference from Photoshop

Same as Photoshop’s Exposure; the difference: offset and gamma live in the same panel, as in PS.

## Verify

```
compo probe <dir> --at 320,240
```
