---
name: feather
description: When a selection edge needs to blend: compositing, local grading, texture blending.
---

# Feather and edge-aware feather

**UI:** 选择 › 羽化… / 羽化（边缘感知）…
**Photoshop:** Same as Photoshop’s feather; the difference: edge-aware feather is its own command, while PS hides it inside Select and Mask.

## When
When a selection edge needs to blend: compositing, local grading, texture blending.

## Steps
1. Build the selection
2. Select › Feather… and enter a radius
3. For textured edges (hair, leaves) use “edge-aware feather” instead

## Traps
- Feathering is destructive to the selection — duplicate the layer first
- A radius larger than the object dissolves the selection

## Verify
```
compo probe <dir> --region 100,100,200,200
```
