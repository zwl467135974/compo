---
id: redo
kind: capability
status: done
family: basics
ui: 编辑 › 重做 (Ctrl+Shift+Z / Ctrl+Y)；工具栏/菜单的「重做」项
verify: compo validate <dir>
ps: Same as Photoshop’s redo; the difference: no multi-level history slider — a single undo/redo chain.
---
# Redo

## When to use it

After undo, bring the step back: re-apply what you just undid.

## Three steps

1. Undo a step (Ctrl+Z)
2. Ctrl+Shift+Z or Ctrl+Y to redo
3. Keep redoing to walk back to the pre-undo state

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Any new action after undo clears the redo stack
- Redo only replays undone actions, not arbitrary history

## Difference from Photoshop

Same as Photoshop’s redo; the difference: no multi-level history slider — a single undo/redo chain.

## Verify

```
compo validate <dir>
```
