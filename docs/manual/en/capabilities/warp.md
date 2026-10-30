---
id: warp
kind: capability
status: done
family: filters
op: warp
ui: 编辑 › 自由变换；拖动四角做透视变形，Enter 提交
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s free transform and warp; the difference: four-corner mapping, no mesh warp.
---
# Free transform and four-corner warp

## When to use it

Map a flat image onto a perspective surface: a screen, a wall, a box. Four-corner warp is the most direct mapping.

## Three steps

1. Select the layer, Edit › Free Transform
2. Drag the four corners onto the target surface
3. Enter commits, Esc cancels

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Dragging a corner scales too — use the modifier to move one corner only
- Heavy warping loses sharpness; start from a large enough source

## Difference from Photoshop

Same as Photoshop’s free transform and warp; the difference: four-corner mapping, no mesh warp.

## Verify

```
compo probe <dir> --at 320,240
```
