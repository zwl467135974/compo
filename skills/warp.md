---
name: warp
description: Map a flat image onto a perspective surface: a screen, a wall, a box.
---

# Free transform and four-corner warp

**Op:** `warp`
**UI:** 编辑 › 自由变换；拖动四角做透视变形，Enter 提交
**Photoshop:** Same as Photoshop’s free transform and warp; the difference: four-corner mapping, no mesh warp.

## When
Map a flat image onto a perspective surface: a screen, a wall, a box. Four-corner warp is the most direct mapping.

## Steps
1. Select the layer, Edit › Free Transform
2. Drag the four corners onto the target surface
3. Enter commits, Esc cancels

## Traps
- Dragging a corner scales too — use the modifier to move one corner only
- Heavy warping loses sharpness; start from a large enough source

## Verify
```
compo probe <dir> --at 320,240
```
