---
id: agent-surface
kind: capability
status: done
family: batch
tool: compo_manifest
ui: MCP：compo_new / manifest / apply / cut_subject / render / export_psd / status / probe
verify: compo validate <dir>
ps: Photoshop has no agent surface; the difference: desktop and agent share one capability set, differing only in efficiency.
---
# The agent surface

## When to use it

Eight tools cover the whole loop: create, read, edit, cut, render, deliver, check status, verify.

## Three steps

1. `compo_manifest` reads structure and ids
2. `compo_apply` edits, with an opId
3. `compo_render` plus `compo_probe` to accept the result

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Always edit through apply — never hand-write manifest.json
- Reference layers by id, never by name

## Difference from Photoshop

Photoshop has no agent surface; the difference: desktop and agent share one capability set, differing only in efficiency.

## Verify

```
compo validate <dir>
```
