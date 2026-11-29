---
id: painted-portrait
kind: capability
status: done
family: draw-type
tool: compo_painted_portrait
ops: faceParse, portraitTone, portraitGlaze, fieldStrokes, portraitFeatures, portraitInk
ui: `compo painted-portrait <dir> [params.json] [--print] [--dry-run] [--preview]` and the MCP tool `compo_painted_portrait`
verify: compo recipe <dir> painted-skin-glaze
ps: Photoshop has no such command — a photo becomes a painted portrait by hand, brush by brush. Here the portrait is measured off the photo (its regions, its luminance and colour as low-pass fields, the flow of the hair) and laid down as flat layers that each remember what made them; what the eye alone reads off one photo, the command is told.
---
# Photo → painted portrait, as one batch

One command measures a photo and paints a portrait from it — the values,
the colour, the strokes — every layer with its recipe, and the result nearly
the photo. It does NOT trace or copy the photo: every output pixel is a flat
layer's colour under mask values, or a stroke; the photo is only ever read
for measurement, each field a mean over a neighbourhood of it.

## When to use it

When a photo should become a painted portrait that keeps the face: the
features where they are and as they are, the skin's own colour, the hair's
own fall — with strokes over it, so it reads as painted. It is the
replication line of `demo/portrait.compo` — eleven days by hand — as one
batch. Where the line stood on 11-27 (flat tone bands, features rebuilt from
measured shapes, line art on the paint; a face "in the right place and still
somebody else's") is one switch away: `glaze: false`.

## Three steps

1. Put the photo in the project as an image layer at document size, and give
   the command a box round the subject to parse (`parseRect`): the parser
   sees one 512² picture, and a subject that fills it parses cleaner
2. If there is line art — a drawing of the owner's, a generator's — name it
   as `ink`: it is hidden under the painting, and reconciled with the paint
   wherever a region is left for it to describe. Its file is never written
3. Run `compo painted-portrait <dir> params.json`, or `compo_painted_portrait`.
   Look first with `--print` (the batch, without running it) and
   `--dry-run --preview` (the result, saved nowhere)

As the agent, one call:
`compo_painted_portrait { projectDir, source: "photo", parseRect: [180, 80, 1070, 1260], ink: "ink" }`.

## What it asks of you

- `source` is the photo layer; it needs its parse, and the batch runs one when
  it has none or `parseRect` is given
- `ink` is the line art (above); `keepInkVisible` leaves it showing under the
  painting
- `id` (default `painted`) names the layers: `<id>-cloth`, `<id>-hair`,
  `<id>-skin` with one tone stop each, their glazes `<id>-<region>-glaze`
  (`-v1…` the values, `-rm`… the tints), their `<id>-<region>-strokes`
- `stages: { strokes, features, ink }` chooses what runs; `seed` (default 7)
  is the one seed of the three stroke layers
- `glaze` says where the fine painting goes and how it is measured: `false`
  for the line as it stood on 11-27; `regions` for a part of it (`['skin']`:
  the face is glazed, the hair and the cloth keep their tone bands and their
  line art); the rest are the kernel's knobs — `sigma` and `range` (the
  low-pass), `edge`, `step`, `levels`, `glazes: false` for a grey painting
- **What no measurement finds, you give:** `jewellery`, `hueTint`, and the
  line-art rules' boxes `inkRules`. Where the glaze paints, the photo's own
  jewellery and garment hues are painted already — pass what lies on a
  region it does not
- The four ops are usable on their own when one stage is wanted —
  `portraitTone`, `portraitGlaze`, `portraitFeatures`, `portraitInk`

## How it paints

- `portraitTone` measures the three regions (skin, hair, cloth) against the
  photo and lays each one's base
- `portraitGlaze` paints a region as **values and glazes**, the way a face is
  worked up in gouache. The photo's three channels are low-passed inside the
  region — features INCLUDED: an eye, a lip, a nostril are where the likeness
  lives. The low-pass is edge-preserving: it flattens texture and leaves
  every dark line its own. The luminance becomes flat grey layers whose masks
  are the cumulative shares of the field between stops; each channel's ratio
  to that luminance becomes one multiply layer (below 1) and one screen layer
  (above 1). Value × ratio is the smoothed channel again — the layers
  reproduce the smoothed photo to under one level of 255. On a boundary between
  regions the photo is read from both of its sides — read from one region's
  side alone, the edge of a steep transition stands twenty levels off, and
  reads as an outline with a gap before it
- `fieldStrokes` lays the strokes over it, in the photo's own tones measured
  where they land: strands along the hair's flow, long strokes on the cloth,
  and on the skin a few broad soft dabs — off the features, and off wherever
  the shading turns fast
- `portraitFeatures` and `portraitInk` run only where something is left for
  them: a region the glaze does not paint, or what no measurement finds.
  With every region glazed there is no line to reconcile — an outline round
  the hair only reads as a cut-out — and the batch lays none

## Traps

- **The box is not a detail.** Parsed whole, a portrait loses an ear and the
  hair swallows a shoulder. A box round the subject gives the parse the
  labels the hand-made run worked from, to the pixel
- **The defaults were measured on one portrait.** Another face, another
  light, another garment: the stages run, the numbers may want changing.
  Every layer carries its recipe, so a re-run with another parameter is one
  batch away
- **A stroke has one colour for its whole path.** On smooth skin a thin long
  stroke reads as a wrinkle; a broad one across a form shadow lays the mean
  of light and shade over both (measured: 10-18 levels off under the jaw, the
  chin read round). So the skin's dabs are broad, and they keep off the
  features and off wherever the skin's shading turns faster than
  `skinDabs.slope` luma per px
- **"Nearly the photo" and "reads as painted" pull against each other.** The
  card's numbers: skin 0.91, hair 2.77, cloth 1.53 levels of mean difference
  from the photo (the hand-made portrait 5.59 / 4.64 / 2.67). Cold readers
  score it 83–89 on likeness against the hand-made 64–65 — and still say
  "too few strokes, like smoothed skin". More visible strokes are further
  from the photo — the line's own trade (2026-11-29: the owner asked for
  "nearly the same"): the batch's strokes are measured constants
  (`PORTRAIT_STROKES_GLAZED` in `src/painted-portrait.ts`). For more of the
  hand, `glaze: false` returns to the line of 11-27, or run the ops on their
  own and give `portraitTone`'s `skinDabs` (`margin`, `slope`) and every
  `fieldStrokes` number yourself
- **It costs about forty seconds** at 1424×1796 (the regions alone are seven
  seconds), and the parse needs the face-parsing model
  (`models/face-parse-r18.onnx`, which ships with the installer) — a photo
  already parsed needs none

## Difference from Photoshop

Photoshop has no photo-to-painted-portrait command; what it has are filters
that filter the photo's own pixels into other pixels. Here every layer is a
flat colour under a mask or a stroke — a palette colour, never a photo's —
and every layer says what made it.

## Verify

```
compo recipe <dir> painted-skin-glaze
```

The answer names `portraitGlaze` and the stops and ratios it measured; `compo
validate <dir>` passes on the stack the batch made; the strokes' recipes
carry `palette.from` naming the photo they measured their tones on.
