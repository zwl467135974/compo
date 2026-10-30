---
name: cli-apply
description: Submit a batch of structural edits that either all apply or none do.
---

# Batch edits: compo apply

**Tool:** `compo_apply`
**UI:** `compo apply <dir> <ops.json | ->`；MCP `compo_apply`
**Photoshop:** Photoshop’s Actions and batch; the difference: ops are data, not a recording — reproducible and versionable.

## When
Submit a batch of structural edits that either all apply or none do. The agent’s main editing entry.

## Steps
1. Write an ops array
2. `compo apply dir ops.json`
3. Verify with `compo validate` and `compo probe`

## Traps
- One failing op rolls back the whole batch
- A reference to a missing layer id fails the batch

## Verify
```
compo validate <dir>
```
