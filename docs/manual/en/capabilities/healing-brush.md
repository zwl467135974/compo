---
id: healing-brush
kind: capability
status: done
family: retouch
op: heal
ui: 工具栏「修复画笔」(J)，Alt+点击取样，再涂抹
verify: compo probe <dir> --region 300,220,40,40
ps: Same as Photoshop’s Healing Brush; the difference: the source point has no crosshair preview.
---
# Healing brush

## When to use it

When clean texture nearby can be borrowed: photo restoration, skin, removing wires.

## Three steps

1. Alt-click a clean source
2. Paint over the blemish
3. Re-sample for each stroke to avoid repeating texture

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A big luminance gap between source and target leaves a patch
- Near hard edges, use a small brush and several passes

## Difference from Photoshop

Same as Photoshop’s Healing Brush; the difference: the source point has no crosshair preview.

## Verify

```
compo probe <dir> --region 300,220,40,40
```
