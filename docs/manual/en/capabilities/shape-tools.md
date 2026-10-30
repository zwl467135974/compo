---
id: shape-tools
kind: capability
status: done
family: draw-type
op: addLayer
ui: 工具栏「矩形/圆角矩形/椭圆/直线」(U)，拖出形状
verify: compo validate <dir>
ps: Same as Photoshop’s shape tools; the difference: no boolean panel — path combining lives in the pen’s path operations.
---
# Shape tools

## When to use it

Geometry you can still edit: buttons, cards, callout boxes, rules. Not pixels — a shape layer.

## Three steps

1. Pick a shape tool and drag out the size
2. Set colour and radius in the options bar
3. Double-click the shape layer to edit its geometry

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A shape layer stays vector until export — scaling never blurs it
- Rasterizing it gives up editability

## Difference from Photoshop

Same as Photoshop’s shape tools; the difference: no boolean panel — path combining lives in the pen’s path operations.

## Verify

```
compo validate <dir>
```
