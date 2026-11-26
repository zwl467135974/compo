---
id: recipes
kind: capability
status: done
family: layers-blend
tool: compo_recipe
ops: fieldStrokes, toneBands, replaceImage
ui: a layer's context menu › 「配方…」
verify: compo recipe <dir> <layer>
ps: Photoshop does not remember what made a layer's pixels: a filter is applied and gone. Here the layer carries its recipe, and the batch that makes it again can be read back.
---
# Recipes: what made a layer, and making it again

## When to use it

When a layer was baked by an op and you want to know how — to change one
number and make it again, to make the same thing in another project, or to
see whether the layer on screen is still what the op wrote.

## Three steps

1. Ask: `compo recipe <dir> <layer>` (or `compo_recipe` with `layerId`) —
   the recipe, and `rerun`, the op batch that makes the layer again
2. Change what you want in the batch — the id is new (`<layer>-again`), the
   seed is the recipe's
3. Apply it: `compo apply <dir> ops.json`. A new layer lands beside the old one

In the editor, a layer with a recipe has 配方… in its context menu: the
record, 复制为 op, and — for 色调分带… and 顺着场铺笔触… — 重新打开…, which
opens that dialog again set from the recipe and writes a new layer.

## What carries a recipe

- `toneBands`, `fieldStrokes`: their resolved parameters, their seed, and
  what they measured (the tone curve, the palette's stops)
- every op that makes a layer's pixels from its parameters alone is stamped
  with the op as it was given: `replaceImage`, `importImage`, `setStrokes`,
  `warp`, `contentAwareScale`, `contentAwareMove`, `puppetWarp`,
  `frequencySeparate`, `cleanMatte`, `softenBoundary`, `applyLensProfile`,
  `applyImage`, `calculations`, `faceRender`, `faceOutline` — the last such
  op on the layer is the one recorded
- the editor's two dialogs, with `by: "owner"`

A layer with no recipe was made by hand, or by an operation that left no
record.

## Traps

- **Two kinds of op, two kinds of re-run.** An op that reads other layers or
  files (`fieldStrokes`, `toneBands`, `replaceImage`…) re-runs exactly. An
  op that transforms a layer's own pixels (`warp`, `cleanMatte`, a lens
  profile…) records the transform and its parameters — its input is the
  project's earlier state. Apply that batch to a copy of the layer as it
  was, or go back with a history snapshot first; applied to the layer as it
  is now, it transforms the transformed pixels. `rerunIsExact` in the reply
  says which kind the op is
- The batch goes to a new id on purpose: the old one is taken by the layer
  itself
- What the recipe kept only as a record is left out of the batch — the curve
  `toneBands` measured, the stops a `fieldStrokes` palette measured. The op
  measures again, and with the same source and seed it measures the same
- Brush strokes do not make a layer, so they leave no recipe: a layer that
  was painted on after its op still names the op

## Difference from Photoshop

A Photoshop filter is applied and gone: nothing on the layer says which
filter, at what setting. Here the layer says what made it, who ran it and
when, and the batch that makes it again is one command away.

## Verify

```
compo recipe <dir> <layer>
```

For an exact op, apply `rerun` and compare: `compo probe <dir> --layer <new> --stats`
reads the same numbers as the original layer.
