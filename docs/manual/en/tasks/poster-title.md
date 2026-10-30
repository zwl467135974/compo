---
id: poster-title
kind: task
status: done
family: draw-type
ui: 文字工具 (T) → 变形文字 (⌒) → 图层效果
verify: compo probe <dir> --region 100,80,300,120
ps: Same as Photoshop’s type and warp; the difference: no paragraph styles or OpenType alternates.
---
# Poster title layout

## When to use it

A poster title must own the frame without burying the subject.

## Steps

1. Set the text block, then the size
2. Enter the title and tune tracking
3. Use Warp Text for an arc if needed
4. Add shadow or stroke for legibility

## Common failures

- If the title is too long, cut the copy — do not crush the tracking
- Warping changes line spacing — re-check the wrap

## Difference from Photoshop

Same as Photoshop’s type and warp; the difference: no paragraph styles or OpenType alternates.

## Verify

```
compo probe <dir> --region 100,80,300,120
```
