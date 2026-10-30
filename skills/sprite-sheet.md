---
name: sprite-sheet
description: Game assets: dozens of frames on one sheet with even spacing, one background and per-cell acceptance.
---

# Sprite-sheet batch

**Tool:** `compo_apply`
**UI:** `compo apply` 批量加层/对齐/导出；配合 probe 检查每个格子
**Photoshop:** Photoshop has no sprite-sheet concept; the difference: we describe the layout as ops and regenerate it repeatably.

## When
Game assets: dozens of frames on one sheet with even spacing, one background and per-cell acceptance.

## Steps
1. Scaffold the target size
2. Apply a batch import and lay the frames out
3. Probe each cell’s centre colour
4. Export PNG and hand off

## Traps
- Mismatched frame sizes shift everything — normalise first
- Use align/distribute for gaps instead of hand-computed coordinates

## Verify
```
compo validate <dir>
```
