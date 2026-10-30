---
name: content-aware-fill
description: Remove a whole region: passers-by, signs, clutter.
---

# Content-aware fill

**UI:** 编辑 › 内容感知填充（需选区）
**Photoshop:** Same as Photoshop’s Content-Aware Fill; the difference: no sampling-area brush — the algorithm picks sources itself.

## When
Remove a whole region: passers-by, signs, clutter. Faster than cloning, but it needs usable surrounding texture.

## Steps
1. Select the thing to remove
2. Edit › Content-Aware Fill
3. If the seam shows, contract the selection and retry

## Traps
- Structural lines (railings, brick joints) break
- Flat backgrounds work best; busy texture needs hand cleanup

## Verify
```
compo probe <dir> --region 300,220,120,80
```
