---
name: locks-provenance
description: Whenever a batch touches a layer the owner may have made.
---

# Locks that bind, and who made a layer

**Tool:** `compo_apply`
**UI:** the lock toggle in the Layers panel; the provenance mark on each row (👤 owner · unrecorded · α agent)
**Photoshop:** Photoshop's layer lock; the difference: here the lock binds the agent's batch ops too, and a layer records who made it — Photoshop keeps no such record.

## When
Whenever a batch touches a layer the owner may have made. The lock used to be advice on the agent's surface — the brush ops respected it, `replaceImage`, `removeLayer` and `setMask` walked through — and nothing said whose work a layer held, so a rule of the agent's once cut the owner's hand-drawn ear outlines into dashes. Now the lock stops every op, and a layer that is the owner's — or may be — asks before it is rewritten whole.

## Steps
1. Send the batch. When a layer is protected the reply is a refusal: nothing was written
2. Read it — it names the layer, why it is protected, and the ways out
3. Look at the layer (`compo_render` with `layers: ["id"]`), then paint onto it — or send the op again with `force: true` when the rewrite is what was meant

## Traps
- Every layer of a document that predates the record is unrecorded, and unrecorded is protected: in a document shared with the owner, most of them are theirs. `force` is for meaning it, not for making the error go away
- A layer with no record that is really the agent's is released once: `updateLayer { id, patch: { madeBy: "agent" }, force: true }` — changing the record of a protected layer is guarded too
- A hand-written manifest has no records. Say who made the layers (`madeBy: "agent"`) in fixtures and scripts, or the batch needs `force` on every whole rewrite
- `compo_cut_subject` replaces the mask whole: it takes the same `force`
- The record is additive — it never changes a document's version, and the render is identical either way

## Verify
```
compo validate <dir>
```

A refused batch leaves the manifest byte-identical; the marks (`madeBy`, `touchedBy`) are readable in it.
