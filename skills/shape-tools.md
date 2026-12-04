---
name: shape-tools
description: Geometry you can still edit: buttons, cards, callout boxes, rules.
---

# Shape tools

**Op:** `addLayer`
**UI:** 工具栏「矩形/圆角矩形/椭圆/直线」(U)，拖出形状；选项栏「填充 / 对齐边缘」
**Photoshop:** Same as Photoshop’s shape tools; the difference: no boolean panel — path combining lives in the pen’s path operations.

## When
Geometry you can still edit: buttons, cards, callout boxes, rules. Not pixels — a shape layer.

## Steps
1. Pick a shape tool and drag out the size — the drag lands on whole pixels
2. Set the fill in the options bar; double-click the shape layer to edit its geometry, colour and stroke
3. Leave 对齐边缘 (Align Edges) on for crisp straight edges

## Traps
- Edges are anti-aliased: curves are smooth, and a straight edge on a pixel boundary stays crisp
- An inside stroke only recolours the rim — the layer's box does not grow, and no fill shows through the stroke's anti-aliased edge
- Align Edges fits what the shape paints: a pen path whose edge falls mid-pixel moves half a pixel when you tick it; the stored geometry is untouched, so unticking it renders the path where it was
- A shape layer stays vector until export — scaling never blurs it
- Rasterizing it gives up editability

## Verify
```
compo validate <dir>
```
