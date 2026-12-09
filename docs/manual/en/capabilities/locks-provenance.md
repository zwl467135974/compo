---
id: locks-provenance
kind: capability
status: done
family: layers-blend
tool: compo_apply
ui: the lock toggle in the Layers panel; the provenance mark on each row (👤 owner · unrecorded · α agent)
verify: compo validate <dir>
ps: Photoshop's layer lock; the difference: here the lock binds the agent's batch ops too, and a layer records who made it — Photoshop keeps no such record.
---
# Locks that bind, and who made a layer

## When to use it

Whenever a batch touches a layer the owner may have made. The lock used to be advice on the agent's surface — the brush ops respected it, `replaceImage`, `removeLayer` and `setMask` walked through — and nothing said whose work a layer held, so a rule of the agent's once cut the owner's hand-drawn ear outlines into dashes. Now the lock stops every op, and a layer that is the owner's — or may be — asks before it is rewritten whole.

## Three steps

1. Send the batch. When a layer is protected the reply is a refusal: nothing was written
2. Read it — it names the layer, why it is protected, and the ways out
3. Look at the layer (`compo_render` with `layers: ["id"]`), then paint onto it — or send the op again with `force: true` when the rewrite is what was meant

## Parameters

- `force: true` on any op — the batch says this edit of a protected layer is meant. Per op: the next op on the same layer needs its own
- `layer.madeBy` — `"owner"` (made in the editor, or claimed) or `"agent"` (made by an op). Absent: no record
- `layer.touchedBy` — who else has written the layer's pixels or mask; the editor adds `"owner"`, ops add `"agent"`
- `by` on a stroke record — who added that stroke
- A locked layer refuses everything that changes its pixels, mask, placement or existence; opacity, blend, visibility, order and rename stay free, and so does clearing the lock (`updateLayer { id, patch: { locked: null } }`)
- Rewritten whole, so refused on the owner's and the possibly-owner's: `removeLayer`, `replaceImage`, `importImage` over its file, `setLayerAnimation`, `setMask`, `clearMask`, `setMaskSource`, `pathToMask`, `applyImage`, `calculations`, `refineMask`, `setStrokes`, `warp`, `contentAwareScale`, `contentAwareMove`, `frequencySeparate`, `cleanMatte`, `softenBoundary`, `applyLensProfile`. Brush strokes, fills, `heal`, `convStrokes`, `liquify`, `puppetWarp` and the face ops are not refused — they add to the layer. `removeLayer` of a folder is judged on every layer inside it, under both rules
- In the editor: the lock toggle stops painting, transform, move and delete; each row carries a mark — 👤 the owner's (made or painted on here), α the agent's, · no record

## Traps

- Every layer of a document that predates the record is unrecorded, and unrecorded is protected: in a document shared with the owner, most of them are theirs. `force` is for meaning it, not for making the error go away
- A layer with no record that is really the agent's is released once: `updateLayer { id, patch: { madeBy: "agent" }, force: true }` — changing the record of a protected layer is guarded too
- A hand-written manifest has no records. Say who made the layers (`madeBy: "agent"`) in fixtures and scripts, or the batch needs `force` on every whole rewrite
- `compo_cut_subject` replaces the mask whole: it takes the same `force`
- The record is additive — it never changes a document's version, and the render is identical either way

## Difference from Photoshop

Photoshop's lock stops the tools in the panel it was clicked in; an action or a script walks through it, and nothing records who made a layer. Here the lock is one statement read by both the editor and the batch, and the record of who made what is what the batch reads before it destroys anything.

## Verify

```
compo validate <dir>
```

A refused batch leaves the manifest byte-identical; the marks (`madeBy`, `touchedBy`) are readable in it.
