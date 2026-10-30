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
1. Pick the move tool and drag the layer
2. Ctrl+T for free transform: drag a corner to scale, outside to rotate
3. Enter commits, Esc cancels

## Traps
- You move whatever the Layers panel has selected — check it first
- With the mask targeted, dragging moves the mask, not the pixels

## Verify
```
compo validate <dir>
```
