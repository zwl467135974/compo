---
name: painted-portrait
description: When a photo should become a painted portrait that keeps the face: the features where they are and as they are, the skin's own colour, the hair's own fall — with strokes over it, so it reads as painted.
---

# Photo → painted portrait, as one batch

**Tool:** `compo_painted_portrait`
**Op:** `faceParse`, ` portraitTone`, ` portraitGlaze`, ` fieldStrokes`, ` portraitFeatures`, ` portraitInk`, ` portraitDetail`
**UI:** 图层 › 「手绘肖像…」; `compo painted-portrait <dir> [params.json] [--print] [--dry-run [--preview]]` and the MCP tool `compo_painted_portrait`
**Photoshop:** Photoshop has no such command — a photo becomes a painted portrait by hand, brush by brush, and a photo made "clearer" is sharpened, filtered pixels. Here the portrait is measured off the photo (its regions, its luminance and colour as low-pass fields, the flow of the hair, each eye column by column) and laid down as flat layers and strokes that each remember what made them; what the eye alone reads off one photo, the command is told.

## When
When a photo should become a painted portrait that keeps the face: the features where they are and as they are, the skin's own colour, the hair's own fall — with strokes over it, so it reads as painted. It is the replication line of `demo/portrait.compo` — eleven days by hand — as one batch. Where the line stood on 11-27 (flat tone bands, features rebuilt from measured shapes, line art on the paint; a face "in the right place and still somebody else's") is one switch away: `glaze: false`.

## Steps
1. Put the photo in the project as an image layer at document size, and give the command a box round the subject to parse (`parseRect`): the parser sees one 512² picture, and a subject that fills it parses cleaner
2. If there is line art — a drawing of the owner's, a generator's — name it as `ink`: it is hidden under the painting, and reconciled with the paint wherever a region is left for it to describe. Its file is never written
3. Run `compo painted-portrait <dir> params.json`, or `compo_painted_portrait`. Look first with `--print` (the batch, without running it) and `--dry-run --preview` (the result, saved nowhere) — or, in the editor, 图层 › 「手绘肖像…」 (below) As the agent, one call: `compo_painted_portrait { projectDir, source: "photo", parseRect: [180, 80, 1070, 1260], ink: "ink" }`.

## Traps
- **The box is not a detail.** Parsed whole, a portrait loses an ear and the hair swallows a shoulder. A box round the subject gives the parse the labels the hand-made run worked from, to the pixel
- **The defaults were measured on one portrait.** Another face, another light, another garment: the stages run, the numbers may want changing. Every layer carries its recipe, so a re-run with another parameter is one batch away
- **A stroke has one colour for its whole path.** On smooth skin a thin long stroke reads as a wrinkle; a broad one across a form shadow lays the mean of light and shade over both (measured: 10-18 levels off under the jaw, the chin read round). So the skin's dabs are broad, and they keep off the features and off wherever the skin's shading turns faster than `skinDabs.slope` luma per px
- **"Nearly the photo" and "reads as painted" pull against each other.** The card's numbers: skin 1.09, hair 2.77, cloth 1.53 levels of mean difference from the photo (the hand-made portrait 5.59 / 4.64 / 2.67; before the eyes' detail the skin stood at 0.91 — the detail is plainer than the photo by design). Cold readers score the portrait with the eyes' detail 85–91 on likeness over five rounds of four (the glaze alone stood at 83–89), 71–79 on the features and 67–71 on craft — no measurable change, inside the readers' own ±5. What the first draft's lashes drew (four readers of four: "a clump of black spikes at the outer corner") was softened over four rounds to a mention by some, and the worst problem of none.
- **The eyes' detail is designed, and knows its own limits.** Its anchors are read to about a pixel; the corners to two or four (a corner's shade hides where two margins meet); the fold is where the lid's light is a tenth gone above its brightest skin — in this photo the shade under the brow, not a line of its own. At 1× and 2.5× the eye reads as an eye with lashes; at 6× it is a sketch. `strength` (0..1.5) scales every stroke; `stages: { detail: false }` lays none. It covers the eyes only — lips, brows and the hairline are the next detail stages
- **It costs about forty seconds** at 1424×1796 (the regions alone are seven seconds, the eyes' detail under two), and the parse needs the face-parsing model (`models/face-parse-r18.onnx`, which ships with the installer) — a photo already parsed needs none

## Verify
```
compo recipe <dir> painted-detail
```

The answer names `portraitDetail`, its seed and what it measured — each eye's
iris and corners, its pupil, the columns of its opening; `compo recipe <dir>
painted-skin-glaze` names `portraitGlaze` and the stops and ratios it
measured; `compo validate <dir>` passes on the stack the batch made; the
strokes' recipes carry `palette.from` naming the photo they measured their
tones on.
