---
id: portrait-swap-bg
kind: task
status: done
family: selection-mask
tool: compo_cut_subject
ui: 选择 › 选择主体 → 选区 → 图层蒙版 → 置入背景 → 拖到最底
verify: compo probe <dir> --subject --region 0,0,160,160
ps: Select and Mask + background replacement
---
# Swap a portrait background, keep the hair

Goal: lift the person off the original background, drop them onto a new one,
with no hard fringe and no ghost of the old background.

## When to use it

E-commerce portraits, ID-photo background swaps, extracting a person before a
composite. **Not** for a subject that matches the background colour, or one
that is largely translucent — draw a rough selection first in those cases.

## Desktop steps

1. Open the image, select the person's layer, **Select › Select Subject**,
   wait for the selection.
2. **Select › Selection to Layer Mask** — the background goes transparent.
3. Click the mask thumbnail and paint with a **0-hardness brush**: white brings
   hair back, black removes leftovers.
4. **File › Place** the new background, then drag it **below** the person in
   the Layers panel.
5. Check the hair. A pale fringe means the mask is incomplete — go back to
   step 3, do not re-run the cut.

## Agent version

```bash
compo cut-subject portrait --layer hero
compo apply portrait - <<'JSON'
[
  { "op": "cleanMatte", "id": "hero", "radius": 2 },
  { "op": "addLayer",
    "layer": { "id": "bg", "kind": "image", "name": "Background" },
    "imageSource": "/abs/path/bg.jpg" },
  { "op": "reorderLayer", "id": "bg", "above": null }
]
JSON
```

- `cleanMatte` removes the old background's colour caught between hair strands
- `addLayer.imageSource` copies the background into the project (no external
  path in the manifest)
- `reorderLayer ... above: null` puts the background at the bottom

## Verify

```bash
compo probe portrait --subject --region 0,0,160,160
```

| Signal | Expected | When it fails |
|---|---|---|
| `subject.coverage` | 0.1–0.9 | 0 = cut nothing, 1 = removed nothing |
| top-left region `coverage` | near 0 | the old background is still there |
| top-left region `mean` | new background colour ±6 | background layer is misplaced or the wrong file |
| `subject.touchesEdge` | false | subject touches the canvas — grow it first |

## Difference from Photoshop

Photoshop runs "Select and Mask" in its own workspace with a live edge preview.
We go selection → mask → paint directly on the canvas, with no separate
workspace.
Cost: no live edge preview. Benefit: the mask stays an ordinary layer property
you can revisit forever; nothing is baked into pixels.

## Common failures

- **Hair turns into grey mush**: `cleanMatte` radius is too high; drop it to 1–2
- **A green/blue rim around the subject**: the original background was a solid
  colour and the mask edge picked it up; add `cleanMatte` or contract the mask
  by 1 px
- **The background covers the person**: `reorderLayer` did not take effect —
  check that a later `addLayer` did not push the background back to the top
