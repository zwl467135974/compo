---
name: brush
description: Add pixels, paint masks, draw freehand.
---

# Brush

**Op:** `strokePath`
**UI:** 工具栏「画笔」(B)；选项栏调大小/硬度/不透明度/流量
**Photoshop:** Size, hardness and opacity as in Photoshop's brush; the default paint engine adds pressure size, flow, scatter, texture, smoothing, symmetry and presets.

## When
Add pixels, paint masks, draw freehand. On a mask it changes luminance, not colour.

## Steps
1. Pick the brush and set size and hardness
2. Drag on the canvas
3. 0 hardness for transitions, 100 for hard edges

## Traps
- Low flow builds up with every pass — count your strokes
- A stroke painted inside a selection or under lock-alpha carries both on its engine record (format 27) and replays as it was painted; a `density` record does not — a legacy stroke painted inside a selection is exact again only under the same selection
- Colour is meaningless on a mask — only luminance counts

## Verify
```
compo probe <dir> --at 100,20
```
