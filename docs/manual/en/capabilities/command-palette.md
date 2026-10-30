---
id: command-palette
kind: capability
status: done
family: basics
ui: 设置 › 命令面板 (Ctrl+Shift+P)；输入关键字过滤所有动作
verify: compo validate <dir>
ps: Same as Photoshop’s quick search (Shift+Shift); the difference: it searches commands only, not layer names.
---
# Command palette

## When to use it

For keyboard users: summon any command, jump to a layer or switch a tool by typing a few characters.

## Three steps

1. Ctrl+Shift+P opens it
2. Type “flip” or “export” to filter
3. Arrow keys to pick, Enter to run

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- The palette lists actions only — it does not invent commands
- Esc closes it; it does not remember the last query

## Difference from Photoshop

Same as Photoshop’s quick search (Shift+Shift); the difference: it searches commands only, not layer names.

## Verify

```
compo validate <dir>
```
