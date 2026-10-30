---
name: lasso
description: Objects with an irregular but clear outline.
---

# Lasso and polygonal lasso

**UI:** 工具栏「套索」自由拖；Shift+L 切多边形套索，逐点点击后回到起点闭合
**Photoshop:** Same as Photoshop’s lasso group; the difference: no magnetic lasso — edge snapping is handled by Select Subject and edge-aware feather.

## When
Objects with an irregular but clear outline. Polygonal suits hard edges (buildings, products); freehand suits hand-drawn contours.

## Steps
1. Trace the edge, or click point by point
2. Return to the start (or double-click) to close
3. Shift/Alt add and subtract, same as the marquee

## Traps
- Switching tools before closing a polygon loses the selection
- Use the polygonal lasso for shaky hands — do not force a freehand trace

## Verify
```
compo probe <dir> --region 120,120,180,180
```
