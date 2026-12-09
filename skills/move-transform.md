---
name: move-transform
description: Put a layer where it belongs, scale and rotate it.
---

# Move and free transform

**UI:** 工具栏「移动」(V) 拖动；编辑 › 自由变换 (Ctrl+T) / 变换精确值…
**Photoshop:** Same as Photoshop’s move and free transform; the difference: no “auto-select” toggle — pick the layer in the panel first.

## When
Put a layer where it belongs, scale and rotate it. The first move of almost every job.

## Steps
1. Pick the move tool and drag the layer; the arrow keys nudge it 1 px (Shift = 10 px, Alt moves a copy)
2. Ctrl+T for free transform: drag a corner to scale, the box to move; just outside a corner the pointer becomes the rotate arrow and a drag rotates — the size or the angle shows beside the pointer
3. Enter commits, Esc cancels

## Traps
- You move whatever the Layers panel has selected — check it first
- With the mask targeted, dragging moves the mask, not the pixels
- A drag rotates on whole degrees, Shift in steps of 15°; for a fraction, type it into the angle field or Exact Transform
- With the move tool, 0–9 set the selected layers’ opacity (0 = 100%, 4 then 5 typed quickly = 45%) — not while a transform is open

## Verify
```
compo validate <dir>
```
