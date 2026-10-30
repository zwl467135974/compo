---
id: lasso
kind: capability
status: done
family: selection-mask
ui: 工具栏「套索」自由拖；Shift+L 切多边形套索，逐点点击后回到起点闭合
verify: compo probe <dir> --region 120,120,180,180
ps: Same as Photoshop’s lasso group; the difference: no magnetic lasso — edge snapping is handled by Select Subject and edge-aware feather.
---
# Lasso and polygonal lasso

## When to use it

Objects with an irregular but clear outline. Polygonal suits hard edges (buildings, products); freehand suits hand-drawn contours.

## Three steps

1. Trace the edge, or click point by point
2. Return to the start (or double-click) to close
3. Shift/Alt add and subtract, same as the marquee

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Switching tools before closing a polygon loses the selection
- Use the polygonal lasso for shaky hands — do not force a freehand trace

## Difference from Photoshop

Same as Photoshop’s lasso group; the difference: no magnetic lasso — edge snapping is handled by Select Subject and edge-aware feather.

## Verify

```
compo probe <dir> --region 120,120,180,180
```
