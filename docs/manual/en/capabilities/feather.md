---
id: feather
kind: capability
status: done
family: selection-mask
ui: 选择 › 羽化… / 羽化（边缘感知）…
verify: compo probe <dir> --region 100,100,200,200
ps: Same as Photoshop’s feather; the difference: edge-aware feather is its own command, while PS hides it inside Select and Mask.
---
# Feather and edge-aware feather

## When to use it

When a selection edge needs to blend: compositing, local grading, texture blending.

## Three steps

1. Build the selection
2. Select › Feather… and enter a radius
3. For textured edges (hair, leaves) use “edge-aware feather” instead

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Feathering is destructive to the selection — duplicate the layer first
- A radius larger than the object dissolves the selection

## Difference from Photoshop

Same as Photoshop’s feather; the difference: edge-aware feather is its own command, while PS hides it inside Select and Mask.

## Verify

```
compo probe <dir> --region 100,100,200,200
```
