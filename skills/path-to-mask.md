---
name: path-to-mask
description: Turn a vector outline into a mask while keeping the edge precise and re-editable.
---

# Path to mask

**Op:** `pathToMask`, ` pathFromImage`
**UI:** agent-only：`compo apply` 的 `pathToMask`（桌面端用钢笔闭合后走「选区 → 蒙版」）
**Photoshop:** Photoshop takes three steps (path → selection → mask); we have one op, while the desktop still goes through the selection.

## When
Turn a vector outline into a mask while keeping the edge precise and re-editable. Especially useful in batch.

## Steps
1. Create a closed path (`addPath`)
2. `pathToMask` with the layer and path
3. Check coverage with `probe --subject`

## Traps
- An open path is rejected
- Path coordinates are document space — a canvas resize invalidates them

## Verify
```
compo probe <dir> --at 64,96 --at 128,96
```
