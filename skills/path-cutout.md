---
name: path-cutout
description: Hard-edged products (boxes, bottles, hardware) come out cleaner with the pen than with a matte model.
---

# Pen-cut a product

**Op:** `pathToMask`
**UI:** 钢笔 (P) 逐点勾轮廓 → 闭合 → 路径转蒙版
**Photoshop:** Same as pen cutouts in Photoshop; the difference: no convert-point tool — anchor types are changed in the path selector.

## When
Hard-edged products (boxes, bottles, hardware) come out cleaner with the pen than with a matte model.

## Steps
1. Zoom to 200% and place points along the outline
2. Curves: fewer points plus handles
3. Close the path
4. Convert to a mask and check the edge

## Traps
- Too many points harden the edge, especially on curves
- An open path cannot become a mask

## Verify
```
compo probe <dir> --subject --region 0,0,120,120
```
