---
id: path-to-mask
kind: capability
status: done
family: draw-type
ops: pathToMask, pathFromImage
ui: agent-only：`compo apply` 的 `pathToMask`（桌面端用钢笔闭合后走「选区 → 蒙版」）
verify: compo probe <dir> --at 64,96 --at 128,96
scenario: path-mask
expect: point[0].r>200;point[0].g<40;point[1].r<30
ps: Photoshop takes three steps (path → selection → mask); we have one op, while the desktop still goes through the selection.
---
# Path to mask

## When to use it

Turn a vector outline into a mask while keeping the edge precise and re-editable. Especially useful in batch.

## Three steps

1. Create a closed path (`addPath`)
2. `pathToMask` with the layer and path
3. Check coverage with `probe --subject`

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- An open path is rejected
- Path coordinates are document space — a canvas resize invalidates them

## Difference from Photoshop

Photoshop takes three steps (path → selection → mask); we have one op, while the desktop still goes through the selection.

## Verify

```
compo probe <dir> --at 64,96 --at 128,96
```
