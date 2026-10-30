---
id: sprite-sheet
kind: task
status: done
family: batch
tool: compo_apply
ui: `compo apply` 批量加层/对齐/导出；配合 probe 检查每个格子
verify: compo validate <dir>
ps: Photoshop has no sprite-sheet concept; the difference: we describe the layout as ops and regenerate it repeatably.
---
# Sprite-sheet batch

## When to use it

Game assets: dozens of frames on one sheet with even spacing, one background and per-cell acceptance.

## Steps

1. Scaffold the target size
2. Apply a batch import and lay the frames out
3. Probe each cell’s centre colour
4. Export PNG and hand off

## Common failures

- Mismatched frame sizes shift everything — normalise first
- Use align/distribute for gaps instead of hand-computed coordinates

## Difference from Photoshop

Photoshop has no sprite-sheet concept; the difference: we describe the layout as ops and regenerate it repeatably.

## Verify

```
compo validate <dir>
```
