---
id: history-brush
kind: capability
status: done
family: basics
op: strokePath
ui: 工具栏「历史记录画笔」(Y)；设置 › 历史记录… 选源状态
verify: compo validate <dir>
ps: Same as Photoshop’s History Brush; the difference: no snapshots — only a linear state list.
---
# History brush

## When to use it

Paint part of the image back to an earlier state instead of undoing everything. The best fix when you over-edited.

## Three steps

1. Settings › History… and pick the source state
2. Pick the history brush
3. Paint over the area to restore

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Painting without picking a source state does nothing visible
- History has a limit; the oldest states are dropped past it

## Difference from Photoshop

Same as Photoshop’s History Brush; the difference: no snapshots — only a linear state list.

## Verify

```
compo validate <dir>
```
