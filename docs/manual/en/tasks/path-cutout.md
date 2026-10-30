---
id: path-cutout
kind: task
status: done
family: draw-type
op: pathToMask
ui: 钢笔 (P) 逐点勾轮廓 → 闭合 → 路径转蒙版
verify: compo probe <dir> --subject --region 0,0,120,120
ps: Same as pen cutouts in Photoshop; the difference: no convert-point tool — anchor types are changed in the path selector.
---
# Pen-cut a product

## When to use it

Hard-edged products (boxes, bottles, hardware) come out cleaner with the pen than with a matte model.

## Steps

1. Zoom to 200% and place points along the outline
2. Curves: fewer points plus handles
3. Close the path
4. Convert to a mask and check the edge

## Common failures

- Too many points harden the edge, especially on curves
- An open path cannot become a mask

## Difference from Photoshop

Same as pen cutouts in Photoshop; the difference: no convert-point tool — anchor types are changed in the path selector.

## Verify

```
compo probe <dir> --subject --region 0,0,120,120
```
