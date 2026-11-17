---
name: blur-smudge
description: Soften locally, push texture around, fake a depth-of-field transition.
---

# Blur and smudge

**UI:** 工具栏「模糊画笔」(Shift+B) / 「涂抹」；文件 › 导出柔化记录（v16）
**Photoshop:** Same as Photoshop’s blur and smudge tools; the difference: no “sample all

## When
Soften locally, push texture around, fake a depth-of-field transition. A brush, not a filter — it goes exactly where you paint.

## Steps
1. Pick the blur brush and set strength and size
2. Paint repeatedly over the area to soften
3. Smudge pushes an edge into its background

## Traps
- Blur eats detail — keep it off faces
- Smudge direction decides the texture flow; against the structure it turns muddy
- Records replay in order over the layer's pixels — appending a record to a layer that already contains the blur double-applies it (the pixels are the rasterization of the list)

## Verify
```
compo probe <dir> --at 320,240
```
