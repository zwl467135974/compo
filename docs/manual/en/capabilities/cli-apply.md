---
id: cli-apply
kind: capability
status: done
family: batch
tool: compo_apply
ui: `compo apply <dir> <ops.json | -> [--dry-run] [--preview [out.png]] [--thumbs N] [--maps N]`；MCP `compo_apply`
verify: compo validate <dir>
ps: Photoshop’s Actions and batch; the difference: ops are data, not a recording — reproducible and versionable.
---
# Batch edits: compo apply

## When to use it

Submit a batch of structural edits that either all apply or none do. The agent’s main editing entry. The reply is a receipt — what changed, what was written, what each touched layer looks like — and a dry run answers the same before anything is saved.

## Three steps

1. Write an ops array (a JSON file, or `-` for stdin)
2. `compo apply dir ops.json` — add `--dry-run --preview preview.png` first when the batch is expensive to redo
3. Read the report: `touched`, `removed`, `written` and the per-layer receipts; then `compo probe` for exact pixels

## Parameters

- `--dry-run` / `dryRun: true` — run the batch on a scratch copy and save nothing
- `--preview [out]` / `preview: true` — also render the result: written to `out`, or returned as an image over MCP (≤ 1024 px a side)
- `--thumbs N`, `--maps N` / `thumbs: N` — per-layer images for layers whose pixels or mask were written (default 4, 0 = none)

## Traps

- One failing op rolls back the whole batch
- A reference to a missing layer id fails the batch
- An image file an earlier op wrote stays on disk when a later op fails — the manifest is what rolls back
- `null` in an `updateLayer` patch clears the field; it is the only way to release a clip over JSON
- A group is made with `addLayer { layer: { id, kind: "image", isGroup: true } }` and carries no pixels

## Difference from Photoshop

Photoshop’s Actions and batch; the difference: ops are data, not a recording — reproducible and versionable.

## Verify

```
compo validate <dir>
```

The report’s `written` list is the set of files the batch produced; `compo probe` reads the pixels.
