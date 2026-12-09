---
id: groups
kind: capability
status: done
family: layers-blend
ops: addLayer, removeLayer
ui: 图层 › 成组 / 解组；面板底部同名按钮
verify: compo validate <dir>
ps: Same as Photoshop’s groups; the difference: pass-through is the default, as in PS, but no other group mode is exposed.
---
# Groups and ungrouping

## When to use it

Once a stack grows, collect layers by role: subject, background, type, grading.

## Three steps

1. Select several layers
2. Layer › Group
3. A group’s visibility, opacity and mask apply to the whole subtree

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Groups are pass-through by default: inner blends still interact with what is below
- Ungrouping drops the group’s opacity — check it first
- Deleting a group deletes everything in it, nested groups included, as Photoshop’s "Delete Group and Contents" does — ungroup first to keep the layers; one locked layer anywhere inside, and the delete is refused

## Difference from Photoshop

Same as Photoshop’s groups; the difference: pass-through is the default, as in PS, but no other group mode is exposed.

## Verify

```
compo validate <dir>
```
