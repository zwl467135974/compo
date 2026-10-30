---
id: flip-canvas
kind: capability
status: done
family: basics
ui: 编辑 › 水平翻转画布 / 垂直翻转画布；工具栏「水平翻转」「垂直翻转」按钮
verify: compo validate <dir>
ps: Same as Photoshop’s Image › Image Rotation › Flip Canvas; the difference: no 180°/90° rotation entry.
---
# Flip canvas

## When to use it

Mirror the whole image: flip horizontal for a symmetric layout, vertical for a reflection.

## Three steps

1. Edit › Flip Canvas Horizontal (or the ↔ button)
2. Vertical is the same (↕)
3. Undoable — undo and retry if off

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Flip is document-wide — every layer turns together
- Not the same as Free Transform › Flip, which flips only the selected layer

## Difference from Photoshop

Same as Photoshop’s Image › Image Rotation › Flip Canvas; the difference: no 180°/90° rotation entry.

## Verify

```
compo validate <dir>
```
