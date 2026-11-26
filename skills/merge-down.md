---
name: merge-down
description: When two layers no longer need separate editing and the stack should shrink.
---

# Merge down

**UI:** 图层 › 合并向下
**Photoshop:** Same as Photoshop’s merge down: the pair is composited on its own and the result replaces the lower layer. The difference: no “merge visible”.

## When
When two layers no longer need separate editing and the stack should shrink.

## Steps
1. Select the upper layer (an image or a solid layer)
2. Layer › Merge Down (Ctrl+E)
3. The result replaces the lower layer: its name, its blend mode, its group, and its own clip base and live mask stay

## Traps
- The upper layer's blend mode, opacity, mask and effects are baked into the pixels. The lower layer's blend mode is kept, as in Photoshop; its opacity is baked
- A blend mode has nothing to blend with where the lower layer is transparent — the upper layer shows as plain colour there
- What is merged into a clipped lower layer takes its clip. Two clipped layers stay clipped to their base, and the base's soft edge gates the merged layer once, as a whole
- Inside a group at less than full opacity the picture changes a little where the upper layer does not simply cover: a group's opacity scales each child on its own, and one layer cannot stand for two scaled ones
- Hidden layers are skipped, as by the compositor: their pixels are not in the result
- It refuses, and says why in the status bar, when the layer below is a group or an adjustment (`不是普通图像图层`), when the two are in different folders, or when either is locked. The menu is grayed when the active layer carries no pixels or nothing is below it

## Verify
```
compo validate <dir>
```

A merge leaves no reference dangling — layers clipped to either one, or fed
by either as a live mask, follow the result — so the saved project must
validate.
