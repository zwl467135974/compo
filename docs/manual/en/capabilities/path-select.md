---
id: path-select
kind: capability
status: done
family: basics
ops: updatePath, deletePath
ui: 工具栏「路径选择」(A，再按换直接选择)；拖锚点或手柄调整
verify: compo validate <dir>
ps: Same as Photoshop’s path selection and direct selection; the difference: both live in one tool, cycled with A.
---
# Path selection and editing

## When to use it

When a pen outline needs adjusting: move a point, reshape a curve, drop a stray anchor.

## Three steps

1. Pick the path tool and click the path
2. Drag anchors to move, handles to reshape
3. Then convert to a mask or stroke it

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Dragging a whole selected path moves all of it — click into anchor level first
- Paths are document-level, so switching layers does not lose them

## Difference from Photoshop

Same as Photoshop’s path selection and direct selection; the difference: both live in one tool, cycled with A.

## Verify

```
compo validate <dir>
```
