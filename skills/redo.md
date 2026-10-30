---
name: redo
description: After undo, bring the step back: re-apply what you just undid.
---

# Redo

**UI:** 编辑 › 重做 (Ctrl+Shift+Z / Ctrl+Y)；工具栏/菜单的「重做」项
**Photoshop:** Same as Photoshop’s redo; the difference: no multi-level history slider — a single undo/redo chain.

## When
After undo, bring the step back: re-apply what you just undid.

## Steps
1. Undo a step (Ctrl+Z)
2. Ctrl+Shift+Z or Ctrl+Y to redo
3. Keep redoing to walk back to the pre-undo state

## Traps
- Any new action after undo clears the redo stack
- Redo only replays undone actions, not arbitrary history

## Verify
```
compo validate <dir>
```
