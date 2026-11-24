# The portrait colouring pipeline (`demo/paint/`)

[English](README.md) | [中文](README.zh-CN.md)

Everything the painted portrait in `demo/portrait.compo` is made of, in the
order it runs. The rule the whole pipeline obeys: **the photo is only ever
READ for measurement** — every output pixel is a palette colour, a mask value
or a stroke; no photo colour is ever copied.

| stage | script | what it writes into the project |
|---|---|---|
| measure | `../parse-map.ts` | `demo/genesis-face/parse-labels.png` — the face parser's 19-class label map at native resolution (~1 label per document pixel) |
| A regions | `a-regions.ts` | `images/skin.region.png`, `hair.region.png`, `cloth.region.png` — the class shapes, hole-filled; every boundary snapped to the photo's luminance step (hair\|skin, cloth\|skin, and the outer silhouette against the backdrop) with the snapped points chained into tracks and smoothed along the track; the notch of hair over each ear's top closed; unassigned pixels inside the subject take the nearest region; every region cut hard on the photo's bottom edge and on its two side cuts |
| C tone curves | `c-layers.ts` | `p-cloth`, `p-hair`, `p-skin` (opaque bases) + `*-t1..t5` stop layers: each a solid colour from the region's measured luma→rgb curve, masked by the cumulative share of a smoothed luminance field (`images/<region>.t<k>.png`); `p-skin-blush` (the skin's measured redness anomaly); the fields themselves as `images/<region>.field.png`; parameters → `../genesis-face/paint-params.json` |
| E features | `e-features.ts` | `p-features` — brows, eyes (the lid's shadow on the sclera and the lash band as per-column gradients read off the photo), nose (the nostrils at their measured size and darkness), lips (the mouth line tracked from the centre outward, smoothed, darkest at the corners), the ears' tint, studs, the necklace, the plum inner top (the cloth's measured green deficit) |
| H strokes | `h-strokes.ts` | `p-hair-strokes`, `p-skin-strokes`, `p-cloth-strokes` — the brush strokes: colours from the same measured palette (the level nearest the stroke's luma), directions measured (the hair's flow from the structure tensor of the hair's own luma, averaged over 10px; skin strokes along the isophotes of the shading field, none in a crease); one seed, same strokes |
| G line art | `g-ink.ts` | `line-art` — reconciled with the paint by geometry (the pre-reconciliation ink stays as the hidden layer `ink-original`); the owner's jaw line re-drawn as one smooth curve where they put it; inside the two ear boxes no rule applies, the owner's ear outlines stay whole; `p-jaw-shadow` — the soft shadow under that line |

Reading tools (nothing here touches the project): `layer-sheet.ts` (every
layer alone over magenta), `pair-crop.ts` / `zoom.ts` (photo vs ink vs paint
at any scale), `ink-sheet.ts` (ink layers over white — on the zoom sheet's
dark ground the strokes vanish), `ink-overlay.ts` (an ink layer in one colour
on the photo: where a hand-drawn line really runs), `probe.ts` /
`probe-labels.ts` / `sample.ts` (pixel read-outs), `calibrate.ts` (render vs
photo, per region: the mean signed and absolute RGB difference),
`dump-px.ts`, `inspect-features.ts`.

Run it:

```sh
npx tsx demo/parse-map.ts          # once (needs models/face-parse-r18.onnx)
npx tsx demo/paint/a-regions.ts
npx tsx demo/paint/c-layers.ts
npx tsx demo/paint/e-features.ts   # --inspect prints the measured curves
npx tsx demo/paint/h-strokes.ts    # optional seed argument
npx tsx demo/paint/g-ink.ts
npx tsx demo/paint/calibrate.ts    # the numeric check
npx tsx demo/restore-workbench.ts && npx tsx demo/live-look.ts   # the live-view render
```

The stages are deterministic (a fixed seed): the same code gives the same
pixels, so a reading sheet cut before a rebuild is comparable after it. The
reading sheets and stage previews in `demo/genesis-face/` carry a timestamp
and are git-ignored; only the layer SOURCES the ops import and the live view
are tracked.

## Retired

`demo/coloring-*.ts`, `demo/selfiter-*.ts`, `demo/measure-eyes.ts`,
`demo/ear-stray-erase.ts` are the first colouring attempt (rectangular
patch layers). Their layers no longer exist in the project, so they fail if
run; they stay for the record — see `docs/coloring-retrospective-2026-11-24.md`.

## Notes that cost time

- `@napi-rs/canvas`: `ctx.clip(path, 'evenodd')` is a no-op, and
  `destination-in` under a translated context either does nothing or erases
  everything — clip before drawing, with a single consistently wound outline.
  `updateLayer` with `clipTo: undefined` clears a stale clip (a layer once
  clipped to the skin silently lost its pendant).
- `lib.ts`'s `dilate` / `erode` are exact square filters; `blurField` is 8-bit
  (masks and 0..1 fields), `gaussFloat` / `boxBlurF` are full-precision (any
  field).
- A boundary snapped scan line by scan line is a comb: chain the snapped
  points into tracks and smooth along them before rasterizing.
- A geometric ink rule must not run blind over hand-drawn lines: "remove ink
  within 6px of the subject's edge" shredded the owner's ear outlines, which
  lie ON that edge. Look at the line on the photo (`ink-overlay`) first.
- Measure a flow on the region's own pixels. The photo's white cut edge is a
  strong horizontal step; within ~30px of it the tensor turned every hair
  stroke into a horizontal band.
- A line tracked per column is stepped, and a crisp line shows steps a soft
  photo hides: smooth it well past its own resolution before drawing.
- A judge's (or your own) estimate is a hypothesis. Before changing a shape,
  read the photo: two columns × 20 rows of `sample.ts` settle most arguments.

