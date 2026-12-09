---
name: groups
description: Once a stack grows, collect layers by role: subject, background, type, grading.
---

# Groups and ungrouping

**Op:** `addLayer`, ` removeLayer`
**UI:** 图层 › 成组 / 解组；面板底部同名按钮
**Photoshop:** Same as Photoshop’s groups; the difference: pass-through is the default, as in PS, but no other group mode is exposed.

## When
Once a stack grows, collect layers by role: subject, background, type, grading.

## Steps
1. Select several layers
2. Layer › Group
3. A group’s visibility, opacity and mask apply to the whole subtree

## Traps
- Groups are pass-through by default: inner blends still interact with what is below
- Ungrouping drops the group’s opacity — check it first
- Deleting a group deletes everything in it, nested groups included, as Photoshop’s "Delete Group and Contents" does — ungroup first to keep the layers; one locked layer anywhere inside, and the delete is refused

## Verify
```
compo validate <dir>
```
