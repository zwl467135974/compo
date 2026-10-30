---
name: product-cutout
description: E-commerce hero images: lift a product off any background onto white or a new one.
---

# Product cutout on white

**Tool:** `compo_cut_subject`
**UI:** 选择 › 选择主体 → 选区 → 图层蒙版 → 导出 PNG
**Photoshop:** Photoshop goes Select Subject → Select and Mask → output mask; we skip a step but have no live edge preview.

## When
E-commerce hero images: lift a product off any background onto white or a new one.

## Steps
1. Select the product layer and run Select Subject
2. Selection to Layer Mask
3. Contract the mask by 1 px to kill background bounce
4. Place a white background and export PNG

## Traps
- A ring of background colour: contract the mask 1 px or run cleanMatte
- Transparent products (glass) need the pen, not this

## Verify
```
compo probe <dir> --subject --region 0,0,120,120
```
