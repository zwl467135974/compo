---
name: corrections
description: When the owner corrects the agent's work by hand on a layer and the agent must take that correction as the spec.
---

# Corrections: the owner's hand as a protocol

**Tool:** `compo_revisions`
**Op:** `addMark`, ` resolveMark`, ` removeMark`
**UI:** the 「提交修正…」 dialog, the 「审阅标记」 panel and the 「修订…」 list in the 图层 menu
**Photoshop:** Photoshop has no counterpart: a correction is a conversation about pixels. Here the owner's hand arrives as data and a picture, and a rule cannot go over it unseen.

## When
When the owner corrects the agent's work by hand on a layer and the agent must take that correction as the spec. The line's own case: an agent's rule cut the owner's hand-drawn ear outlines into dashes. The correction used to travel through a merge script outside the product; now it is a named revision the agent has to read.

## Steps
1. In the editor, paint the correction on its own layer. Add review marks with 图层 › 「添加审阅标记」: drag a region, write a sentence
2. Choose 图层 › 「提交修正…」: pick the layer, name it, write a note, and submit. The editor writes the overlay picture, records the revision and saves
3. As the agent, call `compo_revisions` and LOOK at each unread overlay before any rule; pass `read: ["r-…"]` with the batch that applies the rule

## Traps
- Submitting needs a saved project: the overlay is a file in the project folder
- A stroke painted through a route with no data form (a selection or lock-alpha on, the mask as the target, the GPU engine) is in the overlay only; the revision says how many
- An overlay is read at ≤ 1024 px a side over MCP; the full file is at `overlayPath` for a closer look
- `read` is the batch's word that it looked: it lands with the batch, and a dry run records nothing

## Verify
```
compo revisions <dir>
```

Unread revisions come first with their notes and mark texts; `overlayPath` names the picture.
