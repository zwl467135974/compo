---
id: layer-stack
kind: capability
status: done
family: layers-blend
ops: addLayer, removeLayer, reorderLayer
ui: 图层 › 新建图层 / 复制图层 / 删除图层；面板里拖拽重排
verify: compo validate <dir>
scenario: layer-ops
ps: Same as Photoshop’s layer stack; the difference: no layer search and no nesting-depth hint.
---
# Layer stack: add, duplicate, delete, reorder

## When to use it

The starting point of any multi-layer job. Stack order decides what covers what.

## Three steps

1. Ctrl+N adds an empty layer, Ctrl+J duplicates
2. Drag in the panel to reorder
3. Dropping onto a group header nests it — watch the indent

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Delete is undo-only, there is no trash
- Reordering can change a clipping base — re-check clipTo

## Difference from Photoshop

Same as Photoshop’s layer stack; the difference: no layer search and no nesting-depth hint.

## Verify

```
compo validate <dir>
```
