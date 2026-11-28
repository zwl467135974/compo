---
name: painted-portrait
description: When a photo should become a flat-colour painted portrait in the line the project's own demo portrait was painted: regions of tone, visible strokes that follow the forms, features read off the face, a line art sitting on the paint.
---

# Photo → painted portrait, as one batch

**Tool:** `compo_painted_portrait`
**Op:** `faceParse`, ` portraitTone`, ` fieldStrokes`, ` portraitFeatures`, ` portraitInk`
**UI:** `compo painted-portrait <dir> [params.json] [--print] [--dry-run] [--preview]` and the MCP tool `compo_painted_portrait`
**Photoshop:** Photoshop has no such command — a photo becomes a painted portrait by hand, brush by brush. Here the portrait is measured off the photo (regions, tone curves, features, the flow of the hair) and laid down as layers that each remember what made them; the hand's part is what the eye reads off one photo and tells the command.

## When
When a photo should become a flat-colour painted portrait in the line the project's own demo portrait was painted: regions of tone, visible strokes that follow the forms, features read off the face, a line art sitting on the paint. It is the replication line of `demo/portrait.compo` — eleven days by hand — as one batch.

## Steps
1. Put the photo in the project as an image layer at document size, and give the command a box round the subject to parse (`parseRect`): the parser sees one 512² picture, and a subject that fills it parses cleaner
2. If there is line art — a drawing of the owner's, a generator's — name it as `ink`; it is read and reconciled with the paint, never written. Without it only the silhouette and the neckline are inked
3. Run `compo painted-portrait <dir> params.json`, or `compo_painted_portrait`. Look first with `--print` (the batch, without running it) and `--dry-run --preview` (the result, saved nowhere) As the agent, one call: `compo_painted_portrait { projectDir, source: "photo", parseRect: [180, 80, 1070, 1260], ink: "ink" }`.

## Traps
- **The box is not a detail.** Parsed whole, a portrait loses an ear and the hair swallows a shoulder. A box round the subject gives the parse the labels the hand-made run worked from, to the pixel
- **The defaults were measured on one portrait.** Another face, another light, another garment: the stage runs, the numbers may want changing — the stops of a curve, how far a boundary may move. Every layer carries its recipe, so a re-run with another parameter is one batch away
- **Strokes take the tone layers' own curve.** The stroke layers pass `palette: { curve }`; a palette measured again from the photo drifts from the plates under it and every dab shows. The skin's strokes also keep off creases (`toneBelow`) and off the features (the `skin-dabs` region)
- **It costs about half a minute** at 1424×1796 (the regions alone are seven seconds), and the parse needs the face-parsing model (`models/face-parse-r18.onnx`, which ships with the installer) — a photo already parsed needs none
- **What it gives is a likeness of this line's kind.** Cold readers of the op-painted portrait score it level with the hand-made one on craft, and name what the line has always been weak at: the smile at the corners of the mouth, the weight of the eye lines, the jaw's outline. Those are the kernels' next work, not the command's

## Verify
```
compo recipe <dir> painted-skin
```

The answer names `portraitTone` and the curve it measured; `compo validate
<dir>` passes on the stack the batch made; the strokes' recipes carry
`palette.curve` naming the tone layer under them.
