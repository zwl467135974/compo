---
name: agent-surface
description: Fifteen tools cover the whole loop: create, read, edit, assets, cut, render, deliver, pack, paint (v2 + the face line), verify (probe + the per-cell grid), and check status.
---

# The agent surface

**Tool:** `compo_apply`
**UI:** MCP：new / manifest / apply / asset_search / asset_import / cut_subject /
**Photoshop:** Photoshop has no agent surface; the difference: desktop and agent share one capability set, differing only in efficiency.

## When
Fifteen tools cover the whole loop: create, read, edit, assets, cut, render, deliver, pack, paint (v2 + the face line), verify (probe + the per-cell grid), and check status.

## Steps
1. `compo_manifest` reads structure and ids
2. `compo_apply` edits, with an opId (the FULL op table — every capability lands format-first, so apply is the agent's universal surface)
3. `compo_render` plus `compo_probe` / `compo_face_grid` to accept the result

## Traps
- Always edit through apply — never hand-write manifest.json
- Reference layers by id, never by name
- Pass opId on every mutating call: a timed-out call replays, never double-applies

## Verify
```
compo validate <dir>
```
