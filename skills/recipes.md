---
name: recipes
description: When a layer was baked by an op and you want to know how — to change one number and make it again, to make the same thing in another project, or to see whether the layer on screen is still what the op wrote.
---

# Recipes: what made a layer, and making it again

**Tool:** `compo_recipe`
**Op:** `fieldStrokes`, ` toneBands`, ` replaceImage`
**UI:** a layer's context menu › 「配方…」
**Photoshop:** Photoshop does not remember what made a layer's pixels: a filter is applied and gone. Here the layer carries its recipe, and the batch that makes it again can be read back.

## When
When a layer was baked by an op and you want to know how — to change one number and make it again, to make the same thing in another project, or to see whether the layer on screen is still what the op wrote.

## Steps
1. Ask: `compo recipe <dir> <layer>` (or `compo_recipe` with `layerId`) — the recipe, and `rerun`, the op batch that makes the layer again
2. Change what you want in the batch — the id is new (`<layer>-again`), the seed is the recipe's
3. Apply it: `compo apply <dir> ops.json`. A new layer lands beside the old one In the editor, a layer with a recipe has 配方… in its context menu: the record, 复制为 op, and — for 色调分带… and 顺着场铺笔触… — 重新打开…, which opens that dialog again set from the recipe and writes a new layer. For a raster transform's recipe (`warp`, `contentAwareScale`, `contentAwareMove`, `puppetWarp`, `cleanMatte`, `applyLensProfile`) the parameters are an editable block and there is 就地重跑 — the second trap.

## Traps
- **Two kinds of op, two kinds of re-run.** An op that reads other layers or files (`fieldStrokes`, `toneBands`, `replaceImage`…) re-runs exactly. An op that transforms a layer's own pixels (`warp`, `cleanMatte`, a lens profile…) records the transform and its parameters — its input is the project's earlier state. Apply that batch to a copy of the layer as it was, or go back with a history snapshot first; applied to the layer as it is now, it transforms the transformed pixels. `rerunIsExact` in the reply says which kind the op is
- **A raster transform's recipe re-runs in place, in the editor.** The six — `warp`, `contentAwareScale`, `contentAwareMove`, `puppetWarp`, `cleanMatte`, `applyLensProfile` — record what they read (`recipe.input`: the file, its stamp, the placement as it was; format v26). 配方… shows their parameters as an editable block with a 就地重跑 button. It finds a file that still answers to that stamp — the file itself, when the op wrote a new one and left it where it was (warp and the two content-aware ops), or a snapshot's kept copy, when the op rewrote its own file (the other three) — and runs the op's own pixel step over it with the parameters as edited. With the parameters as they were the layer comes back pixel for pixel; with others, it is the op run with those. One history entry; the recipe becomes the owner's, with the new parameters and the same input, so it re-runs again. When nothing holds the input — no snapshot was taken before the op, or the recipe is from before v26 and has no input — the dialog says which, and nothing is written. The input file is a referenced file: the hygiene does not list it. Undo gives back the placement, the metadata and the recipe; the pixels follow the saved file, as with 清理蒙版
- The batch goes to a new id on purpose: the old one is taken by the layer itself
- What the recipe kept only as a record is left out of the batch — the curve `toneBands` measured, the stops a `fieldStrokes` palette measured. The op measures again, and with the same source and seed it measures the same
- Brush strokes do not make a layer, so they leave no recipe: a layer that was painted on after its op still names the op

## Verify
```
compo recipe <dir> <layer>
```

For an exact op, apply `rerun` and compare: `compo probe <dir> --layer <new> --stats`
reads the same numbers as the original layer.
