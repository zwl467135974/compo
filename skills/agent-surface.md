---
name: agent-surface
description: Eight tools cover the whole loop: create, read, edit, cut, render, deliver, check status, verify.
---

# The agent surface

**Tool:** `compo_manifest`
**UI:** MCP：compo_new / manifest / apply / cut_subject / render / export_psd / status / probe
**Photoshop:** Photoshop has no agent surface; the difference: desktop and agent share one capability set, differing only in efficiency.

## When
Eight tools cover the whole loop: create, read, edit, cut, render, deliver, check status, verify.

## Steps
1. `compo_manifest` reads structure and ids
2. `compo_apply` edits, with an opId
3. `compo_render` plus `compo_probe` to accept the result

## Traps
- Always edit through apply — never hand-write manifest.json
- Reference layers by id, never by name

## Verify
```
compo validate <dir>
```
