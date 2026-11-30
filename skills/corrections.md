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
1. In the editor, paint the correction — on a layer of its own, or right on the agent's layer; the overlay shows what you painted either way. Add review marks with 图层 › 「添加审阅标记」: drag a region, write a sentence
2. Choose 图层 › 「提交修正…」: pick the layer, name it, write a note, and submit. The editor writes the overlay picture, records the revision and saves
3. As the agent, call `compo_revisions` and LOOK at each unread overlay before any rule; pass `read: ["r-…"]` with the batch that applies the rule

## Traps
- Submitting needs a saved project: the overlay is a file in the project folder
- The overlay is drawn from the history entries of the strokes: a stroke older than the history's 100 steps, or painted before the page was reloaded, is a record still but not in the picture — the dialog says so, and the overlay then shows the layer whole
- A stroke of a stamp tool (仿制图章, 修复, 斑点修复, 颜色替换, 背景橡皮擦, 图案图章, 历史记录画笔) cannot be replayed from its record: it reads a source the record does not carry. The path and the settings are there for the agent to read; the pixels are the overlay's
- A stroke of the default brush painted inside a selection is exact again only under the same selection; one the GPU engine rendered, to within 1/255
- An overlay is read at ≤ 1024 px a side over MCP; the full file is at `overlayPath` for a closer look
- `read` is the batch's word that it looked: it lands with the batch, and a dry run records nothing

## Verify
```
compo revisions <dir>
```

Unread revisions come first with their notes, mark texts and `hand` summaries; `overlayPath` names the picture; `compo revisions <dir> --strokes` prints the records themselves.
