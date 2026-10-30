---
id: content-aware-fill
kind: capability
status: done
family: retouch
ui: 编辑 › 内容感知填充（需选区）
verify: compo probe <dir> --region 300,220,120,80
ps: Same as Photoshop’s Content-Aware Fill; the difference: no sampling-area brush — the algorithm picks sources itself.
---
# Content-aware fill

## When to use it

Remove a whole region: passers-by, signs, clutter. Faster than cloning, but it needs usable surrounding texture.

## Three steps

1. Select the thing to remove
2. Edit › Content-Aware Fill
3. If the seam shows, contract the selection and retry

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Structural lines (railings, brick joints) break
- Flat backgrounds work best; busy texture needs hand cleanup

## Difference from Photoshop

Same as Photoshop’s Content-Aware Fill; the difference: no sampling-area brush — the algorithm picks sources itself.

## Verify

```
compo probe <dir> --region 300,220,120,80
```
