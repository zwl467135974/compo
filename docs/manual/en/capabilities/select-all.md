---
id: select-all
kind: capability
status: done
family: basics
ui: 选择 › 全选 (Ctrl+A) / 反选 (Ctrl+Shift+I)
verify: compo validate <dir>
ps: Same as Photoshop’s Select All / Inverse; the difference: no “Reselect” (restore last selection) entry.
---
# Select all and invert

## When to use it

Select the whole canvas in one key (global adjust, border stroke), or invert the current selection (keep the background, drop the subject).

## Three steps

1. Ctrl+A selects all (same as a full-canvas selection)
2. Ctrl+Shift+I inverts an existing selection
3. Then adjust or delete the inverted area

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Select All is a whole-canvas selection regardless of layer
- Invert needs an existing selection — on an empty one it selects everything

## Difference from Photoshop

Same as Photoshop’s Select All / Inverse; the difference: no “Reselect” (restore last selection) entry.

## Verify

```
compo validate <dir>
```
