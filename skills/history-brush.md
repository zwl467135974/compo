---
name: history-brush
description: Paint part of the image back to an earlier state instead of undoing everything.
---

# History brush

**Op:** `strokePath`
**UI:** 工具栏「历史记录画笔」(Y)；设置 › 历史记录… 选源状态
**Photoshop:** Same as Photoshop’s History Brush; the difference: no snapshots — only a linear state list.

## When
Paint part of the image back to an earlier state instead of undoing everything. The best fix when you over-edited.

## Steps
1. Settings › History… and pick the source state
2. Pick the history brush
3. Paint over the area to restore

## Traps
- Painting without picking a source state does nothing visible
- History has a limit; the oldest states are dropped past it

## Verify
```
compo validate <dir>
```
