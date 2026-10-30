---
id: move-transform
kind: capability
status: done
family: basics
ui: 工具栏「移动」(V) 拖动；编辑 › 自由变换 (Ctrl+T) / 变换精确值…
verify: compo validate <dir>
ps: Same as Photoshop’s move and free transform; the difference: no “auto-select” toggle — pick the layer in the panel first.
---
# Move and free transform

## When to use it

Put a layer where it belongs, scale and rotate it. The first move of almost every job.

## Three steps

1. Pick the move tool and drag the layer
2. Ctrl+T for free transform: drag a corner to scale, outside to rotate
3. Enter commits, Esc cancels

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- You move whatever the Layers panel has selected — check it first
- With the mask targeted, dragging moves the mask, not the pixels

## Difference from Photoshop

Same as Photoshop’s move and free transform; the difference: no “auto-select” toggle — pick the layer in the panel first.

## Verify

```
compo validate <dir>
```
