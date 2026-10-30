---
name: merge-down
description: When two layers no longer need separate editing and the stack should shrink.
---

# Merge down

**UI:** 图层 › 合并向下
**Photoshop:** Same as Photoshop’s merge down; the difference: no “merge visible”.

## When
When two layers no longer need separate editing and the stack should shrink.

## Steps
1. Select the upper layer
2. Layer › Merge Down
3. The result takes the lower layer’s name and position

## Traps
- Merging bakes blend modes and effects into pixels — irreversible
- Merging an adjustment bakes it flat; it can no longer be tuned

## Verify
```
compo validate <dir>
```
