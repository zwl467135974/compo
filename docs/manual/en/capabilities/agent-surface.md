---
id: agent-surface
kind: capability
status: done
family: batch
tool: compo_apply
ui: MCP：new / manifest / apply / asset_search / asset_import / cut_subject /
    render / export_psd / status / pack / unpack / stroke / face_paint /
    probe / face_grid
verify: compo validate <dir>
ps: Photoshop has no agent surface; the difference: desktop and agent share one capability set, differing only in efficiency.
---
# The agent surface

## When to use it

Fifteen tools cover the whole loop: create, read, edit, assets, cut,
render, deliver, pack, paint (v2 + the face line), verify (probe + the
per-cell grid), and check status.

## Three steps

1. `compo_manifest` reads structure and ids
2. `compo_apply` edits, with an opId (the FULL op table — every
   capability lands format-first, so apply is the agent's universal
   surface)
3. `compo_render` plus `compo_probe` / `compo_face_grid` to accept the
   result

## Domain composites

- `compo_cut_subject` — the matting cutout in one call
- `compo_stroke` — the brush family headless (v2 strokes as data)
- `compo_face_paint` — the full face-paint loop atomically: faceFit
  (measured silhouettes), faceRender, faceDetail, planStrokes (strands /
  locks / flyaways / glints), optional softenBoundary — opId replay
- `compo_face_grid` — the per-cell ΔE grid (photo layer vs the render,
  ranked worst cells + ASCII heat): the face line's objective WHERE

## Traps

- Always edit through apply — never hand-write manifest.json
- Reference layers by id, never by name
- Pass opId on every mutating call: a timed-out call replays, never
  double-applies

## Difference from Photoshop

Photoshop has no agent surface; the difference: desktop and agent share
one capability set, differing only in efficiency.

## Verify

```
compo validate <dir>
```
