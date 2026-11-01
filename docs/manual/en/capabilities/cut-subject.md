---
id: cut-subject
kind: capability
status: done
family: selection-mask
op: setMask
ops: cleanMatte
ops: cleanMatte
tool: compo_cut_subject
ui: 选择 › 选择主体 → 选择 › 选区 → 图层蒙版
verify: compo probe <dir> --subject --region 0,0,160,160
ps: Select Subject / Select and Mask
---
# Cut out a subject

Separates the subject from the background into a **mask you can keep editing**,
not a selection baked into pixels.

It answers "where is the subject". It does not beautify the edge. Hair,
translucency and subjects touching the canvas edge need follow-up work.

## When to use it

Swapping backgrounds, grading only the subject, extracting an element before
compositing, adding an effect to the subject without touching the backdrop.

**When not to**: the subject and the background are nearly the same colour
(white shirt on a white wall). The model cannot separate them — draw a rough
selection first, then let this refine it.

## Three steps

1. Select the layer, then **Select › Select Subject**. Wait 2–5 s for the
   marching ants.
2. **Select › Selection to Layer Mask**. The selection becomes a layer mask
   and the background turns transparent.
3. Click the mask thumbnail in the Layers panel to paint on it — white brings
   pixels back, black removes them. This is where hair and edges get fixed.

## Choosing a model

| Model | Where it runs | Cost |
|---|---|---|
| u2netp | Desktop default: 4.6 MB, local WASM, offline | Loses some hair and sheer fabric |
| u2net | Agent default (`compo cut-subject`), more accurate | 3–5× slower, more memory |
| birefnet_lite | Hair, sheer fabric, translucency | 30 s+ on CPU (WASM tens of seconds) |

All three ship inside the desktop installer (v0.4.1+): the editor's
**主体模型** dropdown in the options bar picks the tier for **Select
Subject** — u2netp answers instantly, the heavier tiers load from the
install resources on first use and stay cached for the session. The agent
surface (CLI/MCP) picks a tier with `compo cut-subject --model <id>`; on
an installed machine point `COMPO_MODELS` at the install dir (the models
sit in `models\` next to compo-gui.exe). The desktop and the agent default to different models on purpose:
the desktop needs instant feedback, the agent can wait.

## Traps

- **Subject touches the edge**: coverage reads high and the canvas clips the
  edge. Grow the canvas by 20 px (**Image › Canvas Size**) before cutting.
- **Hair disappears**: switch to birefnet_lite, or feather the mask 1 px and
  paint the strands back by hand.
- **Background ghosts remain**: that is an incomplete mask, not a failed cut.
  Paint black on the mask — do not re-run the cut.
- **Grey fringe on the edge**: the mask is hard-edged. Feather 0.5–1 px.

## Difference from Photoshop

Photoshop is "Select Subject → Select and Mask → output a mask": three steps,
and the middle one previews the edge live. The desktop is two steps
(selection → mask) and has **no live edge preview** — you look at the result,
then go back into the mask to fix it.

The agent is one step: `compo cut-subject` installs the mask directly and skips
the selection entirely.

## Verify

```
compo probe <dir> --subject --region 0,0,160,160
```

- `subject.coverage` should land between 0.1 and 0.9; 0 means nothing was cut,
  1 means nothing was removed
- the top-left 160×160 region's `coverage` should be near 0 (the background is
  actually gone)
- `subject.touchesEdge === true` means the subject touches the canvas — see
  the first trap
