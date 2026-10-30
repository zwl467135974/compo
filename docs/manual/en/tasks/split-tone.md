---
id: split-tone
kind: task
status: done
family: tone-color
ui: 曲线（单通道）+ 色彩平衡 + 渐变映射，配合蒙版
verify: compo probe <dir> --at 320,240
ps: Photoshop uses Colour Balance plus Gradient Map; the difference: we have no single split-toning panel.
---
# Split toning

## When to use it

Cinematic grading: cool shadows, warm highlights, neutral midtones.

## Steps

1. Pull the shadows down with Curves and lift the black point slightly
2. Colour Balance: cyan in shadows, warmth in highlights
3. A gentle Gradient Map for the duotone
4. Drop every layer to 30–50% opacity

## Common failures

- Three full-strength adjustments go muddy — keep each light
- Skin breaks first; mask the subject out

## Difference from Photoshop

Photoshop uses Colour Balance plus Gradient Map; the difference: we have no single split-toning panel.

## Verify

```
compo probe <dir> --at 320,240
```
