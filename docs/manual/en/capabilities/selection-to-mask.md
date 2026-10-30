---
id: selection-to-mask
kind: capability
status: done
family: selection-mask
ops: setMask, clearMask
ui: 选择 › 选区 → 图层蒙版；或右键菜单同一项
verify: compo probe <dir> --at 64,96 --at 128,96
scenario: mask-region
expect: point[0].r>200;point[0].g<40;point[1].r<30
ps: Same as Photoshop’s “Add Layer Mask”; the difference: only “reveal selection” exists, not “hide selection”.
---
# Selection to layer mask

## When to use it

When a one-off selection should become a mask you can keep editing. This is the entry point to non-destructive work.

## Three steps

1. Build the selection
2. Select › Selection to Layer Mask
3. Click the mask thumbnail and keep refining with black/white

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- The menu is greyed out without a selection
- Colour in the selection is lost — a mask stores luminance only

## Difference from Photoshop

Same as Photoshop’s “Add Layer Mask”; the difference: only “reveal selection” exists, not “hide selection”.

## Verify

```
compo probe <dir> --at 64,96 --at 128,96
```
