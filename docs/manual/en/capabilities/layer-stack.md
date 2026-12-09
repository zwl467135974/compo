---
id: layer-stack
kind: capability
status: done
family: layers-blend
ops: addLayer, removeLayer, reorderLayer
ui: 图层 › 新建图层 / 复制图层 / 删除图层；图层面板（拖动放置、眼睛、右键菜单）
verify: compo validate <dir>
scenario: layer-ops
ps: Same as Photoshop’s layer stack. A drag shows the line it lands on, Alt makes the drop a copy, an eye can be dragged, and selected rows drag and delete together; the difference: no layer search, no dropping a layer into a folder (Ctrl+G groups), and Shift+Delete deletes the layers, a folder with everything in it — Photoshop gives Delete no such second meaning.
---
# Layer stack: add, duplicate, delete, reorder

## When to use it

The starting point of any multi-layer job. Stack order decides what covers what.

## Three steps

1. Ctrl+N adds an empty layer, Ctrl+J duplicates (with layers selected, each gets a copy, and the copies become the selection)
2. Drag a row in the panel — the line shows the gap, and the layer lands in that gap
3. Hold Alt as you drop to copy; press an eye and drag along the column, and every eye you pass takes the first state

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## In the panel

- **The drop line**: the upper half of a row drops above it, the lower half below it, the empty space past the last row at the very bottom. The gap over the top of a clipping stack has two sides: the half nearer the row above lands above the stack, unclipped; the half nearer the stack joins it — the line steps in.
- **A selection drags together**: dragging one of the selected rows moves them all, in their order, still selected where they land.
- **A long list follows the drag**: held near the list's top or bottom, the list scrolls that way — the faster the nearer the edge — and the line follows the rows as they pass.
- **Alt as you drop = copy**: with Alt held during the drag or at the drop the line turns dashed, and what lands is a copy. Layers copied together keep their clipping among themselves — a copy is clipped to the other copies; a base's copy, landing right above the base, takes over the layers that were clipped to it, and nothing moves on screen.
- **Eyes**: a click toggles that layer; keep the button down and drag along the column, and every eye you pass takes the first state — one undo step. With layers selected, the eye of a selected row works on all of them; Alt+click solos.
- **Context menu**: on a selected row, Show / Hide, Duplicate and Delete work on the whole selection.
- **The clip marker**: a clipped layer carries ↖; hovering it names what the layer is clipped to.

## Traps

- Delete is undo-only, there is no trash
- A delete and a reorder both settle the clipping stack: a clipped layer moved out of its stack is released, and so is everything clipped to a base that was deleted; a layer moved into a stack joins it. A clip written elsewhere with `updateLayer { clipTo }` is not settled
- A layer cannot be dropped into a folder — group with Ctrl+G
- Shift+Delete deletes the selected layers; Delete alone only clears inside a selection, as in Photoshop. A locked layer refuses and says so

## Difference from Photoshop

Same as Photoshop’s layer stack. A drag shows the line it lands on, Alt makes the drop a copy, an eye can be dragged, and selected rows drag and delete together; the difference: no layer search, no dropping a layer into a folder (Ctrl+G groups), and Shift+Delete deletes the layers, a folder with everything in it — Photoshop gives Delete no such second meaning.

## Verify

```
compo validate <dir>
```
