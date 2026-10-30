---
id: old-photo
kind: task
status: done
family: retouch
ui: 修复画笔 + 图章 + 黑白/曲线调整层
verify: compo probe <dir> --at 320,240
ps: Photoshop has Neural Filters’ Photo Restoration; we have no AI restoration — it is all manual.
---
# Restore an old photo

## When to use it

Scratches, creases, fading: repair structure first, tone second.

## Steps

1. Duplicate and zoom to 200% to find scratches
2. Heal them one by one
3. Clone stamp for large losses
4. Curves for contrast, Black & White to kill the cast

## Common failures

- The healing brush leaves grey patches in low-contrast areas
- Desaturate first — scratches become easier to see

## Difference from Photoshop

Photoshop has Neural Filters’ Photo Restoration; we have no AI restoration — it is all manual.

## Verify

```
compo probe <dir> --at 320,240
```
