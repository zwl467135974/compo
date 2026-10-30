---
id: cli-apply
kind: capability
status: done
family: batch
tool: compo_apply
ui: `compo apply <dir> <ops.json | ->`；MCP `compo_apply`
verify: compo validate <dir>
ps: Photoshop’s Actions and batch; the difference: ops are data, not a recording — reproducible and versionable.
---
# Batch edits: compo apply

## When to use it

Submit a batch of structural edits that either all apply or none do. The agent’s main editing entry.

## Three steps

1. Write an ops array
2. `compo apply dir ops.json`
3. Verify with `compo validate` and `compo probe`

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- One failing op rolls back the whole batch
- A reference to a missing layer id fails the batch

## Difference from Photoshop

Photoshop’s Actions and batch; the difference: ops are data, not a recording — reproducible and versionable.

## Verify

```
compo validate <dir>
```
