---
id: corrections
kind: capability
status: done
family: layers-blend
tool: compo_revisions
ops: addMark, resolveMark, removeMark
ui: the 「提交修正…」 dialog, the 「审阅标记」 panel and the 「修订…」 list in the 图层 menu
verify: compo revisions <dir>
ps: Photoshop has no counterpart: a correction is a conversation about pixels. Here the owner's hand arrives as data and a picture, and a rule cannot go over it unseen.
---
# Corrections: the owner's hand as a protocol

## When to use it

When the owner corrects the agent's work by hand on a layer and the agent must take that correction as the spec. The line's own case: an agent's rule cut the owner's hand-drawn ear outlines into dashes. The correction used to travel through a merge script outside the product; now it is a named revision the agent has to read.

## Three steps

1. In the editor, paint the correction on its own layer. Add review marks with 图层 › 「添加审阅标记」: drag a region, write a sentence
2. Choose 图层 › 「提交修正…」: pick the layer, name it, write a note, and submit. The editor writes the overlay picture, records the revision and saves
3. As the agent, call `compo_revisions` and LOOK at each unread overlay before any rule; pass `read: ["r-…"]` with the batch that applies the rule

## Parameters

- A revision holds the correction layer's strokes as data (every route that has a data form: plain, mixer, grain, eraser), a note, the marks sent with it, and an overlay PNG — the strokes drawn on the photo, the backdrop dimmed so they stand out
- While a revision is unread, `compo_apply` refuses a rule that would rewrite a protected layer — removal, replaced pixels, a swapped mask, a mask pass — and `force` does not carry it. Painting onto the layer is never refused, and neither is a property change
- The apply reply carries `review`: the revisions still unread and how many marks are open, so a waiting correction cannot go unnoticed
- `read` is recorded on the revision with an optional note; the owner sees it in 图层 › 「修订…」
- A review mark is a region and a sentence from either hand. The owner's are answered with `resolveMark { id, note }`; the agent's own may be removed with `removeMark`; the owner's may not — an owner's note is answered, never deleted by the agent
- In the editor the marks are drawn on the canvas (the owner's amber, the agent's blue) and listed in the 「审阅标记」 panel: jump to one, answer it, reopen it, delete it
- Marks and revisions merge item by item when the editor and the agent write them in the same session

## Traps

- Submitting needs a saved project: the overlay is a file in the project folder
- A stroke painted through a route with no data form (a selection or lock-alpha on, the mask as the target, the GPU engine) is in the overlay only; the revision says how many
- An overlay is read at ≤ 1024 px a side over MCP; the full file is at `overlayPath` for a closer look
- `read` is the batch's word that it looked: it lands with the batch, and a dry run records nothing

## Difference from Photoshop

Photoshop has nothing of this kind; a correction is a conversation about pixels that lives in chat. Here the owner's hand arrives as data and a picture, and a rule cannot pass it unseen.

## Verify

```
compo revisions <dir>
```

Unread revisions come first with their notes and mark texts; `overlayPath` names the picture.
