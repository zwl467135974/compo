---
name: product-shadow
description: A product should look like it sits on a surface; a grounded shadow reads better than a flat one.
---

# Add a grounded shadow

**UI:** 图层 › 图层效果 → 投影；或复制层 + 变形 + 模糊
**Photoshop:** Photoshop uses a Drop Shadow style or builds it by hand; the difference: our layer shadow has no contour, so hand-building is more controllable.

## When
A product should look like it sits on a surface; a grounded shadow reads better than a flat one.

## Steps
1. Duplicate the product layer and put it below
2. Fill it black and squash it with free transform
3. Blur it (Gaussian or the direct filter)
4. Drop opacity to 20–35%

## Traps
- A hard shadow edge reads as a sticker
- A shadow direction that disagrees with the light breaks the illusion

## Verify
```
compo probe <dir> --region 240,380,160,60
```
