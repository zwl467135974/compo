---
id: magic-wand
kind: capability
status: done
family: selection-mask
ui: 工具栏「魔棒」(W)，选项栏调容差，点击取样
verify: compo probe <dir> --region 0,0,160,160
ps: Same as Photoshop’s wand; the difference: sampling is always the composite — there is no “current layer” option.
---
# Magic wand

## When to use it

Fastest way to select when the background is flat or a gradient and the subject contrasts with it.

## Three steps

1. Pick the wand and set tolerance (the default is conservative)
2. Click the background
3. Shift-click the remaining corners, then Selection to Layer Mask

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- The wand samples the **composite**, not the active layer — hidden layers change the result
- Too small a tolerance shatters the background; start small and add

## Difference from Photoshop

Same as Photoshop’s wand; the difference: sampling is always the composite — there is no “current layer” option.

## Verify

```
compo probe <dir> --region 0,0,160,160
```
