---
name: healing-brush
description: When clean texture nearby can be borrowed: photo restoration, skin, removing wires.
---

# Healing brush

**Op:** `heal`
**UI:** 工具栏「修复画笔」(J)，Alt+点击取样，再涂抹
**Photoshop:** Same as Photoshop’s Healing Brush; the difference: the source point has no crosshair preview.

## When
When clean texture nearby can be borrowed: photo restoration, skin, removing wires.

## Steps
1. Alt-click a clean source
2. Paint over the blemish
3. Re-sample for each stroke to avoid repeating texture

## Traps
- A big luminance gap between source and target leaves a patch
- Near hard edges, use a small brush and several passes

## Verify
```
compo probe <dir> --region 300,220,40,40
```
