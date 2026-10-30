---
id: crop-canvas
kind: capability
status: done
family: basics
ui: 工具栏「裁剪」(C)；图像 › 画布大小… / 图像大小… / 裁掉透明边
verify: compo validate <dir>
ps: Same as Photoshop’s crop and canvas size; the difference: no “delete cropped pixels” toggle — cropping deletes by default.
---
# Crop and canvas size

## When to use it

Change the frame: cut what is extra, leave room around a subject, trim transparent edges.

## Three steps

1. C drags the keep area; Enter applies
2. Canvas Size changes the frame without scaling content
3. Image Size changes pixel dimensions and resamples

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Cropping is destructive (undoable) — duplicate the project or layer first
- Shrinking the canvas cuts content outside it; it does not scale it down

## Difference from Photoshop

Same as Photoshop’s crop and canvas size; the difference: no “delete cropped pixels” toggle — cropping deletes by default.

## Verify

```
compo validate <dir>
```
