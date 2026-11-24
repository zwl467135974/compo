# The colouring stage in retrospect (2026-11-20 → 11-24)

[English](coloring-retrospective-2026-11-24.md) | [中文](coloring-retrospective-2026-11-24.zh-CN.md)

The second stage of the Genesis portrait-replication line: colour. The first
attempt ("colouring steps 1–7" plus two self-iteration rounds) produced a
stack of rectangular patches and scored 25–32 with the cold judges; after the
rebuild it is a painted portrait whose colour matches the photo (mean
per-pixel RGB difference by region: skin 5.1, hair 4.6, cloth 2.6 out of 255)
— and the judges still stop it at **55 / 45 / 38** (likeness / features /
craft). Both halves of that sentence matter. This is written for whoever
picks up the next stage: which tuition was paid here, and which practices
proved right.

## Scale

| date | main line |
|---|---|
| 11-20 → 11-23 | first colouring: the parametric render head as the base (paint-base) → bitmap surgery per part (eyes / brows / ears / neck / body) → two cold-judge rounds, 25–32 |
| 11-23 | diagnosis: every layer laid out alone (layer-sheet) — each one was a rectangle or a misplaced fill; rebuild A/B/C (region masks + flat layers), the rectangular patches gone |
| 11-24 | features repainted from measurement (eyes / brows / lips / nose / jewellery); the line art reconciled with the paint; tone-curve layers replace hand-picked colours; hair strands on the raw per-pixel tensor tried and shelved |
| 11-24, later | strokes stage H lands (the orientation averaged over 10px); the blush from measured redness; boundaries snapped along smoothed tracks; three lean cold-judge rounds — 58 / 50 / 28 → 56 / 42 / 40 → 55 / 45 / 38; one final mechanical round on their remaining notes (below; not re-scored) |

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
| A regions | class shapes → holes filled → every boundary snapped to the photo's luminance step, the snapped points **chained into tracks and smoothed along them** → unassigned pixels inside the subject take the nearest region → cut on the photo's bottom edge and its two side cuts | skin / hair / cloth region masks |
| C tone | each region's measured luma → rgb curve; the **cumulative share** of a smoothed luminance field as the masks, the darkest level opaque underneath; the blush as the skin's measured redness anomaly | flat colour layers × masks × clipping |
| E features | brows = a darkness map; eyes = the iris columns between the sclera + the lash run + the lower-lid search + the outer-corner wing; lips = a per-column redness scan; nose = the nostril luma minima | one features layer |
| H strokes | brush strokes in the palette's own colours (the level nearest the stroke's luma); directions measured — the hair's flow from the structure tensor **averaged over 10px**, the skin along the isophotes of its shading field; a seeded PRNG | three stroke layers, clipped to their regions |
| G ink | classified by **geometry**: ink outside the subject or obsolete removed, the owner's strokes and the lines that still describe the paint kept, silhouette / neckline drawn; the jaw line re-drawn as one smooth curve where the owner put it | a line art that sits on the paint (the original kept as a hidden layer) |

The reading tools matter as much as the line-art stage's did: `layer-sheet`
(every layer alone), `zoom` / `pair-crop` (photo vs painting at any scale),
`ink-sheet` / `ink-overlay` (the ink over white; the ink in one colour on the
photo), `probe` / `sample` (pixel read-outs), `calibrate` (colour difference
by region).

## What the cold judges said

Cold judges: fresh subagents, told nothing of the method, asked to grade the
painting against the photo in three 100-point categories and to name what is
wrong.

| round | likeness | features | craft | what they named |
|---|---|---|---|---|
| first attempt | — | — | — | 25–32: rectangular patches |
| rebuild, round 1 | 58 | 50 | 28 | "a filtered photo + sticker features + an outline" |
| after the strokes + a first fix round | 56 | 42 | 40 | eyes not almond (a round iris filling the opening, white wedges under it, a heavy lid line, grey sockets); the jaw line reads as a mask edge; the hair's strands are uniform thin lines |
| after a measured second round | 55 | 45 | 38 | skin without a visible brush stroke; the jaw line again; brows "block-like"; isolated dark ink lines in the hair; a "check mark" of hair over the ear; the chain faint on the skin; the clothes flat black |

The scores plateaued while the calibration did not move: **colour fidelity is
not painting.** With the tones already right, what moved the craft score was
the presence of a hand (strokes, a line that tapers), and what it could not
move is the fine shape of the features — an eye painted from measured
parameters is in the right place and still is not *her* eye.

The final round took their remaining notes one by one, each answer measured
before it was drawn (the list is also the change log of the last commit):

- **Skin strokes made visible** (the palette's colour, long where the
  isophotes agree on a direction) and **none in a crease** (luma < 150): a dark
  stroke in the nostrils had read as a smear.
- **The jaw line**: tracked from the chin outward, smoothed over ~30 columns,
  re-drawn as one curve that is light under the chin (there the photo turns
  into the neck over a 20px gradient) and firmer at the jaw's angles (the
  photo has a crease there). The under-jaw shadow hangs on the same curve.
- **The owner's ear outlines kept whole.** The geometric rules had cut them
  into dashes (principle 12).
- **Eyes**: the sclera's base raised to the photo's plateau (luma 185–207);
  the lid's shadow per column — deep and long on the inner side, short on the
  outer side, as the photo has it; a shadow above the lower lid; the lash band
  as a downward gradient (skin at the root, black along the lid line: measured
  163 → 53 over nine rows); the iris cooler and darker ((55–70, 40–52, 43–55)
  in the photo).
- **The mouth line** smoothed twice more — the photo's parting sits 3px lower
  across its middle 22px, a soft wave in a soft photo and a kink in a crisp
  line — and **weighted like the photo's**: darkest where it leaves the lips
  (luma 51–57), lighter across the middle (97–101). Three passes darkest in
  the middle had it exactly the wrong way round.
- **The nostrils** at their measured size and darkness (a 16×10 oval, R 133
  at the core): one faint 8×4 dab left the nose undefined.
- The chain darker where it crosses the skin, a crisp pendant, the plum inner
  top as the cloth's measured green deficit, the notch of hair over each ear
  closed.

This round was not re-scored (each judge round costs 5–11 minutes and the
owner asked for the work to be finished).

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
10. **A boundary snapped scan line by scan line is a comb.** Each row found
    its own step; the ear rim trembled and the neckline looked stitched. Chain
    the snapped points into tracks (consecutive lines, same side, within 9px),
    smooth along the track, then rasterize.
11. **A judge is a reader, not an operator.** Judges allowed a shell wrote
    scripts, and three of them thought for 70 minutes ("这三个子agent，思考太久了").
    A lean judge — read-only, given pre-cut side-by-side sheets, a word limit
    and a fixed output form — finishes in 4–11 minutes and says the same
    things.
12. **A judge's estimate is a hypothesis, not a measurement.** "The brows are
    twice as thick" (measured: equal), "the nostrils are 46px apart" (56),
    "no shadow under the jaw" (within 4/255 of the photo), "the hairline peak
    is too high" (within 3px per column): four claims that would have sent the
    work the wrong way. Measure first; fix what the number says.
13. **Before a geometric rule removes a hand-drawn line, look at that line on
    the photo.** "Remove ink within 6px of the subject's edge" is right for a
    floating old contour and wrong for an ear outline, which *is* the edge: it
    shredded the owner's left-ear stroke into dashes along the rim. The
    overlay (`ink-overlay`) showed the line running on the real ear; inside the
    two ear boxes no rule applies now.
14. **Measure a flow on the region's own pixels.** The photo's white cut edge
    is a strong horizontal step; within ~30px of it the structure tensor said
    "horizontal", and every hair stroke at the bottom of the hair became a
    band, a pile of them stacked. Outside the region the luma is flat now.
15. **A crisp line exposes what a soft photo hides.** The mouth line's 3px
    step, the jaw line's kink at the chin: invisible in the photo, a defect in
    ink. A line tracked per column is per-column true and stepped — smooth it
    well past its own resolution (the jaw: two passes of 29 columns).
16. **Weight a line where the photo is dark.** The mouth line, the lash band,
    the lid's shadow on the sclera: each was painted with a flat weight and
    each was wrong in the same way — too even. A per-column read-out of the
    photo (two or three columns, 20 rows) takes a minute and gives the profile.
17. **Remove in a band, not in a box.** The jaw's old pixels had to go; a box
    over the jaw would have taken the neck-side lines that pass under its ends.
    The band follows the tracked curve; the lines beside it stay.

## Shelved

- **The parametric render head (renderHead) does not take part in the final
  painting**: the painting is "segmented regions + tone curves + measured
  features + strokes". Folding that back into the Genesis op surface
  (native-resolution faceParse, tone-curve layers, measured strokes) is future
  work.
- **The fine shape of the features as parameters.** The eyes, the lips and
  the ears are where the likeness score stops. More measurement of the same
  kind (another per-column scan) moved features by a point or two; it did not
  close the gap. The next step is not another parameter — it is either the
  owner's hand on those few square centimetres (as with the line art), or a
  feature-level construction that is designed, not traced.

## Canvas-engine notes (`@napi-rs/canvas`)

- `ctx.clip(path, 'evenodd')` is a no-op; under a translated context
  `destination-in` either does nothing or erases everything. Clip before
  drawing, with a single consistently wound outline.
- `lineTo` after `Path2D.addPath` continues from the end point; two outline
  halves wound against each other fill to nothing under even-odd.
- `updateLayer` with `clipTo: undefined` clears a stale clip. A patch that
  does not carry the key leaves the old value in place — a features layer
  once clipped to the skin silently lost its pendant.
- A vertical gradient that must follow a sloping line is one 1px strip per
  column, each with its own `createLinearGradient` (the sclera's shadow, the
  lash band). One gradient over a band's bounding box does not follow the line.

## Against the line-art stage's rules

Of the five rules that stage set for colouring, rule 2 (lay colour from the
photo) became the tone curve; rule 4 (look at bitmap surgery on a copy first)
was broken once, at the cost of two days; 1, 3 and 5 still hold. One rule is
added: **every layer is "a flat colour + a mask" or "a measured stroke" — no
`fillRect` washes, ever.** And one more, from the judges: **after the colour
is right, the picture is not done — it is not yet painted.**
