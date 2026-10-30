---
name: pen-path
description: When the outline must be exact: product silhouettes, logos, path-to-mask.
---

# Pen and paths

**Op:** `addPath`, ` updatePath`, ` deletePath`
**UI:** 工具栏「钢笔」(P)：点击落点，回到起点/Enter/双击闭合，Esc 取消
**Photoshop:** Same as Photoshop’s pen; the difference: no convert-point tool — anchor types are changed in the path selector.

## When
When the outline must be exact: product silhouettes, logos, path-to-mask. More precise than the lasso, more controllable than the wand.

## Steps
1. Click point by point along the outline
2. Close the path (return to start, or Enter)
3. Adjust anchors with the path tool, then convert to a mask

## Traps
- An open path cannot become a mask
- Too many anchors harden the edge — fewer points with handles for curves

## Verify
```
compo validate <dir>
```
