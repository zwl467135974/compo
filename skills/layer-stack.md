---
name: layer-stack
description: The starting point of any multi-layer job.
---

# Layer stack: add, duplicate, delete, reorder

**Op:** `addLayer`, ` removeLayer`, ` reorderLayer`
**UI:** 图层 › 新建图层 / 复制图层 / 删除图层；面板里拖拽重排
**Photoshop:** Same as Photoshop’s layer stack; the difference: no layer search and no nesting-depth hint.

## When
The starting point of any multi-layer job. Stack order decides what covers what.

## Steps
1. Ctrl+N adds an empty layer, Ctrl+J duplicates
2. Drag in the panel to reorder
3. Dropping onto a group header nests it — watch the indent

## Traps
- Delete is undo-only, there is no trash
- Reordering can change a clipping base — re-check clipTo

## Verify
```
compo validate <dir>
```
