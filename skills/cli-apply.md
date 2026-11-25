---
name: cli-apply
description: Submit a batch of structural edits that either all apply or none do.
---

# Batch edits: compo apply

**Tool:** `compo_apply`
**UI:** `compo apply <dir> <ops.json | -> [--dry-run] [--preview [out.png]] [--thumbs N] [--maps N]`；MCP `compo_apply`
**Photoshop:** Photoshop’s Actions and batch; the difference: ops are data, not a recording — reproducible and versionable.

## When
Submit a batch of structural edits that either all apply or none do. The agent’s main editing entry. The reply is a receipt — what changed, what was written, what each touched layer looks like — and a dry run answers the same before anything is saved.

## Steps
1. Write an ops array (a JSON file, or `-` for stdin)
2. `compo apply dir ops.json` — add `--dry-run --preview preview.png` first when the batch is expensive to redo
3. Read the report: `touched`, `removed`, `written` and the per-layer receipts; then `compo probe` for exact pixels

## Traps
- One failing op rolls back the whole batch
- A reference to a missing layer id fails the batch
- An image file an earlier op wrote stays on disk when a later op fails — the manifest is what rolls back
- `null` in an `updateLayer` patch clears the field; it is the only way to release a clip over JSON
- A group is made with `addLayer { layer: { id, kind: "image", isGroup: true } }` and carries no pixels

## Verify
```
compo validate <dir>
```

The report’s `written` list is the set of files the batch produced; `compo probe` reads the pixels.
