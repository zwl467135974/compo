---
name: mask-paint
description: When a mask edge is wrong and a patch needs to come back or go away.
---

# Paint on a mask

**Op:** `setMask`, ` setMaskSource`
**UI:** 图层面板「蒙版绘画 / 像素绘画」切换按钮，选中蒙版缩略图后画笔生效
**Photoshop:** Same as painting a mask in Photoshop; the difference: an explicit panel toggle instead of implicit thumbnail targeting.

## When
When a mask edge is wrong and a patch needs to come back or go away. Much faster than re-cutting.

## Steps
1. Click the mask thumbnail to target the mask
2. White paints back, black removes
3. 0-hardness for transitions, 100 for hard edges

## Traps
- The usual mistake is still being in pixel-paint mode
- Colour is meaningless on a mask — only luminance matters

## Verify
```
compo probe <dir> --subject --region 0,0,160,160
```
