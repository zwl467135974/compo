---
id: merge-down
kind: capability
status: done
family: layers-blend
ui: 图层 › 合并向下
verify: compo validate <dir>
ps: Same as Photoshop’s merge down; the difference: no “merge visible”.
---
# Merge down

## When to use it

When two layers no longer need separate editing and the stack should shrink.

## Three steps

1. Select the upper layer
2. Layer › Merge Down
3. The result takes the lower layer’s name and position

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Merging bakes blend modes and effects into pixels — irreversible
- Merging an adjustment bakes it flat; it can no longer be tuned

## Difference from Photoshop

Same as Photoshop’s merge down; the difference: no “merge visible”.

## Verify

```
compo validate <dir>
```
