# The colouring stage in retrospect (2026-11-20 → 11-24)

[English](coloring-retrospective-2026-11-24.md) | [中文](coloring-retrospective-2026-11-24.zh-CN.md)

The second stage of the Genesis portrait-replication line: colour. The first
attempt ("colouring steps 1–7" plus two self-iteration rounds) produced a
stack of rectangular patches and scored 25–32 with the cold judges; after the
rebuild it is a soft painted portrait whose colour matches the photo (mean
per-pixel RGB difference by region: skin 4.5, hair 5.4, cloth 2.3 out of 255).
This is written for whoever picks up the next stage: which tuition was paid
here, and which practices proved right.

## Scale

| date | main line |
|---|---|
| 11-20 → 11-23 | first colouring: the parametric render head as the base (paint-base) → bitmap surgery per part (eyes / brows / ears / neck / body) → two cold-judge rounds, 25–32 |
| 11-23 | diagnosis: every layer laid out alone (layer-sheet) — each one was a rectangle or a misplaced fill; rebuild A/B/C (region masks + flat layers), the rectangular patches gone |
| 11-24 | features repainted from measurement (eyes / brows / lips / nose / jewellery); the line art reconciled with the paint; tone-curve layers replace hand-picked colours; hair strands tried and shelved |

## Why the first attempt failed

1. **Every layer was "a rectangle with hard edges"**: a `fillRect` radial wash,
   a per-column neck column, a fill that landed in the wrong place from a
   coordinate-space mix-up, a failed mask that revealed 94% of the head box
   including its white paper. In the composite all one could see was "grey
   rectangles" — not which layer was broken.
2. **Three or four hand-picked colours approximating a tone curve**: where the
   photo's hair reads (94,66,55) at luma 73 it painted (127,99,85) — the
   mid-tones were systematically light and grey, and every tweak made it worse.
3. **Reading the photo across region edges**: a photo's silhouette is a 10px
   blur; read into a mask it becomes a tan band or a dark rim along the contour.
4. **It broke the stage's own rule 4** ("bitmap surgery is looked at on a copy
   before it touches the live project"): broken layers were pushed as they
   were, and "done" meant the script had only produced a preview.

## The rebuilt pipeline (`demo/paint/`)

| stage | method | output |
|---|---|---|
| measure | the face parser at **native resolution** (not the 236×163 head box) | one class label per document pixel |
| A regions | class shapes → holes filled → the hair\|skin and cloth\|skin boundaries snapped to the photo's luminance step → unassigned pixels inside the subject take the nearest region → cut on the photo's bottom edge | skin / hair / cloth region masks |
| C tone | each region's measured luma → rgb curve; the **cumulative share** of a smoothed luminance field as the masks, the darkest level opaque underneath | flat colour layers × masks × clipping |
| E features | brows = a darkness map; eyes = the iris columns between the sclera + the lash run + the lower-lid search + the outer-corner wing; lips = a per-column redness scan; nose = the nostril luma minima | one features layer |
| G ink | classified by **geometry**: ink outside the subject or obsolete removed, the owner's strokes and the lines that still describe the paint kept, silhouette / neckline / chain drawn | a line art that sits on the paint (the original kept as a hidden layer) |

The reading tools matter as much as the line-art stage's did: `layer-sheet`
(every layer alone), `zoom` / `pair-crop` (photo vs painting at any scale),
`probe` / `sample` (pixel read-outs), `calibrate` (colour difference by region).

## Principles that proved right

1. **The composite cannot tell you which layer is broken — lay every layer out
   alone first.** One layer-sheet located what an afternoon of "fixing" had
   been chasing.
2. **Colour = the measured tone curve × a smoothed luminance field.** Piecewise
   linear, stacked with cumulative alpha: plain source-over reproduces the curve
   exactly. Do not hand-pick three or four colours and "tune" them.
3. **A field is read only inside its region and extended to the edge from the
   inside.** A photo's silhouette is always a blur.
4. **"Blur + threshold" is not morphology.** With 8-bit rounding the dilation
   radius drifts (r = 1 grows 2px, r = 3 grows 4px); use exact max / min filters.
5. **Acceptance is measured.** `calibrate.ts` turns "is the colour right" from
   taste into a number.
6. **Look at images enlarged until you can count pixels.** An ASCII luma map
   found a 30px eyeliner wing at the outer corner (a 7px triangle had made the
   eye short and round); a per-column scan showed the parser's lip parting is a
   straight line where the photo's rises 7px into a smile.
7. **Shape comes from measurement, not from parameters.** The iris columns
   between the sclera, the dark run of the lash, the redness of the lips, the
   luma minima of the nostrils — every shape has a recomputable criterion.
8. **The line art must sit on the paint, and the program only does mechanical
   work on it.** The owner's strokes (the jaw U, the left ear) stay as drawn;
   the old contour floating off the hair, the doubled lines and the obsolete
   feature lines go by geometric rule.
9. **A normalized blur** (blur(L·w) / blur(w), w = non-feature pixels) keeps the
   field around an eye from being dragged dark by the lashes; a plain blur plus
   a fill zone only moves the dark ring outward.

## Shelved

- **Strands along the structure tensor** (h-hair-strokes): at this photo's
  resolution the flow field is noise outside the lit waves, and the strokes
  stacked into marbling. The tone-curve hair already carries the wave sheen; to
  retry, smooth the orientation field heavily first.
- **The parametric render head (renderHead) does not take part in the final
  painting**: the painting is "segmented regions + tone curves + measured
  features". Folding that back into the Genesis op surface (native-resolution
  faceParse, tone-curve layers) is future work.

## Canvas-engine notes (`@napi-rs/canvas`)

- `ctx.clip(path, 'evenodd')` is a no-op; under a translated context
  `destination-in` either does nothing or erases everything. Clip before
  drawing, with a single consistently wound outline.
- `lineTo` after `Path2D.addPath` continues from the end point; two outline
  halves wound against each other fill to nothing under even-odd.

## Against the line-art stage's rules

Of the five rules that stage set for colouring, rule 2 (lay colour from the
photo) became the tone curve; rule 4 (look at bitmap surgery on a copy first)
was broken once, at the cost of two days; 1, 3 and 5 still hold. One rule is
added: **every layer is "a flat colour + a mask" or "a measured stroke" — no
`fillRect` washes, ever.**
