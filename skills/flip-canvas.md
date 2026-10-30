---
name: flip-canvas
description: Mirror the whole image: flip horizontal for a symmetric layout, vertical for a reflection.
---

# Flip canvas

**UI:** 编辑 › 水平翻转画布 / 垂直翻转画布；工具栏「水平翻转」「垂直翻转」按钮
**Photoshop:** Same as Photoshop’s Image › Image Rotation › Flip Canvas; the difference: no 180°/90° rotation entry.

## When
Mirror the whole image: flip horizontal for a symmetric layout, vertical for a reflection.

## Steps
1. Edit › Flip Canvas Horizontal (or the ↔ button)
2. Vertical is the same (↕)
3. Undoable — undo and retry if off

## Traps
- Flip is document-wide — every layer turns together
- Not the same as Free Transform › Flip, which flips only the selected layer

## Verify
```
compo validate <dir>
```
