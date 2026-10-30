---
name: select-all
description: Select the whole canvas in one key (global adjust, border stroke), or invert the current selection (keep the background, drop the subject).
---

# Select all and invert

**UI:** 选择 › 全选 (Ctrl+A) / 反选 (Ctrl+Shift+I)
**Photoshop:** Same as Photoshop’s Select All / Inverse; the difference: no “Reselect” (restore last selection) entry.

## When
Select the whole canvas in one key (global adjust, border stroke), or invert the current selection (keep the background, drop the subject).

## Steps
1. Ctrl+A selects all (same as a full-canvas selection)
2. Ctrl+Shift+I inverts an existing selection
3. Then adjust or delete the inverted area

## Traps
- Select All is a whole-canvas selection regardless of layer
- Invert needs an existing selection — on an empty one it selects everything

## Verify
```
compo validate <dir>
```
