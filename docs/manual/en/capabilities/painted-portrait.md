---
id: painted-portrait
kind: capability
status: done
family: draw-type
tool: compo_painted_portrait
ops: faceParse, portraitTone, portraitGlaze, fieldStrokes, portraitFeatures, portraitInk, portraitDetail
ui: 图层 › 「手绘肖像…」; `compo painted-portrait <dir> [params.json] [--print] [--dry-run [--preview]]` and the MCP tool `compo_painted_portrait`
verify: compo recipe <dir> painted-detail
ps: Photoshop has no such command — a photo becomes a painted portrait by hand, brush by brush, and a photo made "clearer" is sharpened, filtered pixels. Here the portrait is measured off the photo (its regions, its luminance and colour as low-pass fields, the flow of the hair, each eye column by column) and laid down as flat layers and strokes that each remember what made them; what the eye alone reads off one photo, the command is told.
---
# Photo → painted portrait, as one batch

One command measures a photo and paints a portrait from it — the values,
the colour, the strokes, and over the eyes a designed detail — every layer
with its recipe, and the result nearly the photo. It does NOT trace or copy
the photo: every output pixel is a flat layer's colour under mask values, or
a stroke; the photo is only ever read for measurement, each field a mean over
a neighbourhood of it.

## When to use it

When a photo should become a painted portrait that keeps the face: the
features where they are and as they are, the skin's own colour, the hair's
own fall — with strokes over it, so it reads as painted. It is the
replication line of `demo/portrait.compo` — eleven days by hand — as one
batch. Where the line stood on 11-27 (flat tone bands, features rebuilt from
measured shapes, line art on the paint; a face "in the right place and still
somebody else's") is one switch away: `glaze: false`.

Over the glazed skin the batch lays the **eyes' detail** (the detail stage,
2026-11-29): where the photo has no more to give — a lash is a band four to
six pixels thick in the file, a pupil and its iris one darkness — the detail
is designed on what the photo measures, and may be plainer than the photo.

## Three steps

1. Put the photo in the project as an image layer at document size, and give
   the command a box round the subject to parse (`parseRect`): the parser
   sees one 512² picture, and a subject that fills it parses cleaner
2. If there is line art — a drawing of the owner's, a generator's — name it
   as `ink`: it is hidden under the painting, and reconciled with the paint
   wherever a region is left for it to describe. Its file is never written
3. Run `compo painted-portrait <dir> params.json`, or `compo_painted_portrait`.
   Look first with `--print` (the batch, without running it) and
   `--dry-run --preview` (the result, saved nowhere) — or, in the editor,
   图层 › 「手绘肖像…」 (below)

As the agent, one call:
`compo_painted_portrait { projectDir, source: "photo", parseRect: [180, 80, 1070, 1260], ink: "ink" }`.

## In the editor

图层 › 「手绘肖像…」 runs the same batch from the editor. The dialog asks for
the photo layer, the line art (read, never written), a prefix for the layer
ids, the seed, which stages run (笔触 / 五官与珠宝 / 线稿 / 眼睛细部), which
regions are glazed, a parse box — and, as JSON, what else the batch takes
(`names`, `regions`, `jewellery`, `hueTint`, `inkRules`, `keepInkVisible`,
`above`, `detail`, and the glaze's knobs). The photo's parse is used when it
has one; else the dialog parses it (the face-parse model, served with the
editor) and keeps the parse on the photo as an undo step of its own — it
stays when the batch is refused.

The editor never calls the op channel. The batch is laid out by the
command's own `paintedPortraitOps` and run through the planners the op
channel uses (`src/paint/portrait-plan.ts`), on a working copy of the stack;
the files are written first, then the stack lands in one undo step. The four
stroke files are baked through the paint engine's wasm shell
(`bake: "native"`), the same records and bytes the native op channel
writes; if the wasm engine did not load, the dialog refuses before laying
the batch. So the layers are the command's layers — named, ordered and
recorded the same way, as the owner's: review them one by one and correct
them here. The mask files and the four stroke files match the op channel
byte for byte; the remaining low-alpha picture (`painted-skin-dabs.png`) can
use a different RGB under transparency, with the same alpha and zero
premultiplied difference. On a clean 1424×1796 project the batch writes 51
files and 54 layers; a photo that already has its parse skips the parse step.

## What it asks of you

- `source` is the photo layer; it needs its parse, and the batch runs one when
  it has none or `parseRect` is given. The eyes' detail needs both eyes in it
- `ink` is the line art (above); `keepInkVisible` leaves it showing under the
  painting
- `id` (default `painted`) names the layers: `<id>-cloth`, `<id>-hair`,
  `<id>-skin` with one tone stop each, their glazes `<id>-<region>-glaze`
  (`-v1…` the values, `-rm`… the tints), their `<id>-<region>-strokes`, and
  `<id>-detail` — the eyes
- `stages: { strokes, features, ink, detail }` chooses what runs; `seed`
  (default 7) is the one seed of the stroke layers and of the detail
- `glaze` says where the fine painting goes and how it is measured: `false`
  for the line as it stood on 11-27; `regions` for a part of it (`['skin']`:
  the face is glazed, the hair and the cloth keep their tone bands and their
  line art); the rest are the kernel's knobs — `sigma` and `range` (the
  low-pass), `edge`, `step`, `levels`, `glazes: false` for a grey painting
- `detail` is the eyes' detail's own knobs (below); `detail: false` lays none.
  It is laid over the glazed skin by default, and not over a face rebuilt
  from shapes — there is no continuous face for it to sit on
- **What no measurement finds, you give:** `jewellery`, `hueTint`, and the
  line-art rules' boxes `inkRules`. Where the glaze paints, the photo's own
  jewellery and garment hues are painted already — pass what lies on a
  region it does not
- The five ops are usable on their own when one stage is wanted —
  `portraitTone`, `portraitGlaze`, `portraitFeatures`, `portraitInk`,
  `portraitDetail`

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
- `portraitDetail` lays the eyes' detail last, over everything painted, as
  one layer of strokes baked through the paint engine, like the batch's other
  strokes (`bake: "native"`)

## The eyes' detail

[docs/assets/eye-detail.png](../../../assets/eye-detail.png) — the photo, the glaze and the glaze with the detail, each eye at 6×; [docs/assets/eye-detail-face.png](../../../assets/eye-detail-face.png) — the face at 1.4×; [docs/assets/eye-detail-measure.png](../../../assets/eye-detail-measure.png) — what the measurement found, drawn over the photo at 6× (the lid's edge, the lower lid, the lash band's top, the fold, the iris, the pupil, the reflections, the corners).

**What is measured** (`measurePortraitEye`, `src/paint/portrait-eye.ts` —
each eye on its own, column by column):

- the opening and its two margins: the upper lid's edge — its dark line's
  bottom where something lighter shows under it, and over the iris the curve
  through the columns beside it (the lash line runs into an iris as dark as
  itself); the lower lid — where what lies under the lid turns into the lid's
  own skin, read against the skin below and the lit skin above. A column
  belongs to the opening while what is under the lid is cooler than skin and
  light enough to be an eye's; the corners are where that ends, followed
  outward where the shade of a corner hides the last few columns
- the lash band — the lid's margin, from the line up to where the lid's skin
  shows — and the fold above the lid's brightest skin
- the iris as a circle through its sides, row by row (each side halfway
  between the iris's own level and the sclera's beside it), its top under the
  lid; the pupil at its centre, its radius read from the luma's rise outward
  where there is one; the reflections inside it, with their boxes and colours
- the colours, each where the thing it colours is: the lash line, the lid's
  skin, the sclera, the iris's rim and middle, the pupil, the lower lid's rim
  and its shade, the fold, the pink of the inner corner

**What is designed** (`designPortraitEye`,
`src/paint/portrait-eye-detail.ts`) — every length a fraction of the iris's
radius, so it scales with the face; every opacity scaled by `strength`:

| part | strokes |
|---|---|
| `crease` | the fold's shade above the lid's platform, soft |
| `band` | the lash band: dark at its line, fading upward into the lid's skin; capped a little under its median (the photo reads it too deep where a corner's shade joins it, and one eye's lid is the heavier) |
| `liner` | the lid's line, swelling toward the outer third (`swell`), running a little past the outer corner (`wing`, in iris radii) |
| `lashes` | two rows out of the middle of the band: short and upright toward the inner corner, long and curled toward the outer one (`inner`, `outer` in iris radii; `curl`; `count`; the finer row under them, `under`) — no two alike in length, lean, curl or weight, and none pointing down where the lid turns into a corner |
| `corner` | the outer corner's shade; the inner corner's pink, and its tear-duct light |
| `lower` | the lower lid's light rim (its wet edge), the shade under it that is its thickness, a few lower lashes toward the outer corner |
| `iris` | the limbal ring (soft, not a drawn line), radial fibres light and dark — none quite like the next — the collarette, the pupil, the measured reflections as soft-edged windows of light, a bounce light opposite them |
| `sclera` | the upper lid's shade on the white of the eye |

Each part is `false` or a record of its knobs: `liner: { wing: false }`,
`lashes: { count: 30, curl: 1.3 }`, `iris: { glints: 0.6, bounce: false }`.
`eyes: "left"` paints one eye. On their own, the strokes are deterministic by
`seed`.

**The two pupils are one size.** Where an eye's pupil could not be read — an
iris as dark as its pupil leaves no rise to read (the card's right eye) — it
takes the other eye's ratio to its iris; where neither could, `pupil` (default
0.25). The recipe records what was measured (`measured`), for the record: a
re-run measures again.

**Standalone**, `portraitDetail { source, id, bake?, … }` makes the layer
above the photo. By default it keeps its strokes as records; `bake: "native"`
keeps those records and writes their pixels through the paint engine. `bake:
true` or `"ts"` uses the shared brush engine and keeps the recipe only. The
painted-portrait batch passes `bake: "native"`.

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
  card's numbers: skin 1.09, hair 2.77, cloth 1.53 levels of mean difference
  from the photo (the hand-made portrait 5.59 / 4.64 / 2.67; before the eyes'
  detail the skin stood at 0.91 — the detail is plainer than the photo by
  design). Cold readers score the portrait with the eyes' detail 85–91 on likeness over five rounds of four (the glaze alone stood at 83–89), 71–79 on the features and 67–71 on craft — no measurable change, inside the readers' own ±5. What the first draft's lashes drew (four readers of four: "a clump of black spikes at the outer corner") was softened over four rounds to a mention by some, and the worst problem of none.
- **The eyes' detail is designed, and knows its own limits.** Its anchors are
  read to about a pixel; the corners to two or four (a corner's shade hides
  where two margins meet); the fold is where the lid's light is a tenth gone
  above its brightest skin — in this photo the shade under the brow, not a
  line of its own. At 1× and 2.5× the eye reads as an eye with lashes; at 6×
  it is a sketch. `strength` (0..1.5) scales every stroke; `stages: { detail:
  false }` lays none. It covers the eyes only — lips, brows and the hairline
  are the next detail stages
- **It costs about forty seconds** at 1424×1796 (the regions alone are seven
  seconds, the eyes' detail under two), and the parse needs the face-parsing
  model (`models/face-parse-r18.onnx`, which ships with the installer) — a
  photo already parsed needs none

## Difference from Photoshop

Photoshop has no photo-to-painted-portrait command, and no "make it clearer"
that paints: what it has are filters that filter the photo's own pixels into
other pixels, and sharpening that thickens what is already there. Here every
layer is a flat colour under a mask or a stroke — a palette colour, never a
photo's — the eyes' lashes are strokes that were not in the file, and every
layer says what made it.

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
