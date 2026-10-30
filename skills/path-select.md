---
name: path-select
description: When a pen outline needs adjusting: move a point, reshape a curve, drop a stray anchor.
---

# Path selection and editing

**Op:** `updatePath`, ` deletePath`
**UI:** 工具栏「路径选择」(A，再按换直接选择)；拖锚点或手柄调整
**Photoshop:** Same as Photoshop’s path selection and direct selection; the difference: both live in one tool, cycled with A.

## When
When a pen outline needs adjusting: move a point, reshape a curve, drop a stray anchor.

## Steps
1. Pick the path tool and click the path
2. Drag anchors to move, handles to reshape
3. Then convert to a mask or stroke it

## Traps
- Dragging a whole selected path moves all of it — click into anchor level first
- Paths are document-level, so switching layers does not lose them

## Verify
```
compo validate <dir>
```
