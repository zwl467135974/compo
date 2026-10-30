---
id: pen-path
kind: capability
status: done
family: draw-type
ops: addPath, updatePath, deletePath
ui: 工具栏「钢笔」(P)：点击落点，回到起点/Enter/双击闭合，Esc 取消
verify: compo validate <dir>
ps: Same as Photoshop’s pen; the difference: no convert-point tool — anchor types are changed in the path selector.
---
# Pen and paths

## When to use it

When the outline must be exact: product silhouettes, logos, path-to-mask. More precise than the lasso, more controllable than the wand.

## Three steps

1. Click point by point along the outline
2. Close the path (return to start, or Enter)
3. Adjust anchors with the path tool, then convert to a mask

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- An open path cannot become a mask
- Too many anchors harden the edge — fewer points with handles for curves

## Difference from Photoshop

Same as Photoshop’s pen; the difference: no convert-point tool — anchor types are changed in the path selector.

## Verify

```
compo validate <dir>
```
