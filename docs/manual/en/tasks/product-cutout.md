---
id: product-cutout
kind: task
status: done
family: selection-mask
tool: compo_cut_subject
ui: 选择 › 选择主体 → 选区 → 图层蒙版 → 导出 PNG
verify: compo probe <dir> --subject --region 0,0,120,120
ps: Photoshop goes Select Subject → Select and Mask → output mask; we skip a step but have no live edge preview.
---
# Product cutout on white

## When to use it

E-commerce hero images: lift a product off any background onto white or a new one.

## Steps

1. Select the product layer and run Select Subject
2. Selection to Layer Mask
3. Contract the mask by 1 px to kill background bounce
4. Place a white background and export PNG

## Common failures

- A ring of background colour: contract the mask 1 px or run cleanMatte
- Transparent products (glass) need the pen, not this

## Difference from Photoshop

Photoshop goes Select Subject → Select and Mask → output mask; we skip a step but have no live edge preview.

## Verify

```
compo probe <dir> --subject --region 0,0,120,120
```
