---
id: blur-smudge
kind: capability
status: done
family: retouch
ui: 工具栏「模糊画笔」(Shift+B) / 「涂抹」；文件 › 导出柔化记录（v16）
verify: compo probe <dir> --at 320,240; the record trail (layer.conv) after a
    `convStrokes` op
ps: Same as Photoshop’s blur and smudge tools; the difference: no “sample all
    layers” option — and our drags persist as data (v16).
---
# Blur and smudge

## When to use it

Soften locally, push texture around, fake a depth-of-field transition. A brush, not a filter — it goes exactly where you paint.

## Three steps

1. Pick the blur brush and set strength and size
2. Paint repeatedly over the area to soften
3. Smudge pushes an edge into its background

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## As data (v16)

Every drag persists as a conv record — `{ kind: 'conv', tool, points,
size, strength }` on the layer's `conv` — through the same kernels the
interactive tool runs (`src/paint/conv.ts`; smudge carries its colour
buffer dab-to-dab, so records replay in list order). The agent applies
them with the `convStrokes` op; the editor exports the session's drags as
a ready-to-apply ops file (文件 › 导出柔化记录（v16）). The face-paint
line's `softenBoundary` op plans the same records from its measured
silhouette tables — see the face-paint manual.

## Traps

- Blur eats detail — keep it off faces
- Smudge direction decides the texture flow; against the structure it turns muddy
- Records replay in order over the layer's pixels — appending a record to a
  layer that already contains the blur double-applies it (the pixels are the
  rasterization of the list)

## Difference from Photoshop

Same as Photoshop’s blur and smudge tools; the difference: no “sample all
layers” option — and our drags persist as data (v16).

## Verify

```
compo probe <dir> --at 320,240
```
