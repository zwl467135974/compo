---
id: blur-smudge
kind: capability
status: done
family: retouch
ui: 工具栏「模糊画笔」(Shift+B) / 「涂抹」
verify: compo probe <dir> --at 320,240
ps: Same as Photoshop’s blur and smudge tools; the difference: no “sample all layers” option.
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

## Traps

- Blur eats detail — keep it off faces
- Smudge direction decides the texture flow; against the structure it turns muddy

## Difference from Photoshop

Same as Photoshop’s blur and smudge tools; the difference: no “sample all layers” option.

## Verify

```
compo probe <dir> --at 320,240
```
