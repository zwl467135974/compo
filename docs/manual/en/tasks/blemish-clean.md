---
id: blemish-clean
kind: task
status: done
family: retouch
ui: 斑点修复 (Shift+J) → 修复画笔 (J) → 减淡/加深塑形
verify: compo probe <dir> --region 300,220,60,60
ps: Photoshop’s frequency separation and neutral-grey are more professional; we ship the tools, not a one-click action.
---
# Clean up a portrait

## When to use it

Blemishes, stray hair, shine: spot first, then texture, then sculpt.

## Steps

1. Duplicate the layer
2. Spot-heal the small blemishes
3. Healing brush for larger areas
4. Dodge and burn for volume

## Common failures

- Over-cleaning erases skin texture
- The healing brush smears across facial edges

## Difference from Photoshop

Photoshop’s frequency separation and neutral-grey are more professional; we ship the tools, not a one-click action.

## Verify

```
compo probe <dir> --region 300,220,60,60
```
