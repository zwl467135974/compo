# Task card portrait-painted-001 — photo → painted portrait

[English](TASK.md) | [中文](TASK.zh-CN.md)

**Profession** Portrait / character paint artist · **Task type** a photo
becomes a flat-colour painted portrait, **through compo** · **Estimated time**
one command, about half a minute at 1424×1796 (the same portrait painted by
hand took the replication line eleven days)

This is the closing card of the iteration list (§5,
`docs/compo-iteration-list-2026-11-24.md`): the list is closed when the
replication line can be re-run through compo instead of around it.

## Materials (in `materials/`)

- `portrait-base.png` (1424×1796): the source photo, read for measurement
- `skin.region.png`, `hair.region.png`, `cloth.region.png`: the three region
  masks at document resolution — the instrument samples inside them (eroded by
  3, 4 and 3 px, so a silhouette's antialiasing is not scored as paint tone)
- `cold-review-current.png`: a prepared side-by-side sheet for a cold judge

The line art that goes with the photo is the reference project's `ink` layer
(`proj/images/ink.png`): the generator's traced lines with the owner's
hand-drawn corrections merged in — an editor session's work.

## Deliverable

`deliverable.png` (1424×1796): the painted portrait — palette colours,
measured masks, measured features and seeded strokes. No photo pixel is
copied into it.

## How the reference run was made

```sh
compo painted-portrait proj portrait.json --print     # the batch, without running it (reference-ops.json)
compo painted-portrait proj portrait.json             # runs it: 11 ops, every layer with its recipe
compo render proj -o deliverable.png
```

`portrait.json` holds what is true of **this** photo and of no other: the
box round the subject that parses cleanly, the points of the jewellery and
the tinted garment read off the photo by eye, and the boxes the line-art
rules skip. Everything else — how wide a stroke, how far a boundary moves,
which luma stops a curve has — is the kernels' default, measured on the
portrait line. `proj/` is the project as the command left it (29 layers):
open it in the editor to review the painting layer by layer — each made layer
carries its recipe (配方… in the layer's context menu) and re-runs exactly.

`hand-made.png` is the baseline the numbers and the judges are set against:
the same portrait as `demo/paint/` painted it by hand
(`demo/genesis-face/live-look-full.png`).

## Acceptance instrument

**1. The numbers.** `npx tsx scripts/task-accept-portrait-painted001.ts cases/task-corpus/portrait-painted-001`
— all 8 checks must pass:

1. the output is exactly 1424×1796, the source's size;
2. the skin's mean absolute RGB difference from the photo, inside the eroded
   mask, is ≤ 6.5/255;
3. the hair's is ≤ 6/255;
4. the cloth's is ≤ 4/255.

The thresholds are the hand-made run's own numbers with a margin (it measures
5.59, 4.64 and 2.67): a painting that keeps the photo's colour as well as the
hand did passes.

**2. A cold judge.** Fresh readers, told nothing of how either picture was
made, each see the photo beside ONE painting — whole and at the face — and
score it 0–100 on likeness, features and craft, and name its three worst
faults. Read-only, a word limit, a fixed form: a judge is a reader, not an
operator (docs/coloring-retrospective-2026-11-24.md). **The painting stands
level with the baseline when its mean score in each category is within 10 of
the baseline's** — judged in the same round, with the same sheets and form.
A judge's estimate is a hypothesis, not a measurement: before changing a
shape for a judge's note, measure the photo.

## Where the reference run stands (2026-11-27)

**Numbers: PASS 8/8** — skin 6.28, hair 4.49, cloth 2.62 (mean |ΔRGB| out of
255; the hand-made baseline 5.59 / 4.64 / 2.67).

**Cold judges: four readers, two per picture, same round, same form.**

| | likeness | features | craft | mean |
|---|---|---|---|---|
| hand-made baseline | 65, 68 | 58, 60 | 56, 62 | **66.5 / 59 / 59** |
| this deliverable (through compo) | 60, 60 | 55, 58 | 60, 60 | **60 / 56.5 / 60** |

Within 10 in every category: craft level (60 against 59), features 2.5
under, likeness 6.5 under. Two readers a picture is few, and the readers
disagree with each other by up to 6 points on one picture — but the likeness
gap is recorded as it is, not waved off as noise. Stated plainly: the
threshold (within 10) was set after this round was read; it is a calibration,
not a blind prediction, and a later round should test it blind.

**What the four named** — the same faults on both pictures, which is what
two paintings from one set of measurements should show:

1. the lips are a flat block of red with a hard edge, the corners do not
   turn up, and the photo's slight smile is gone;
2. the eye lines are heavy — a dark smudge at the outer corners — the eyes
   read stiff and not quite a pair;
3. the skin of the cheeks and forehead is mottled and grey-yellow;
4. the jaw reads wide and its outline hard; the nose is two dark dots with
   little form round them.

## Attribution

Every remaining note is a **kernel** note, not a command note: the command
re-runs the line (that was this card's question), and what it re-runs is
what the line measured. The smile at the mouth's corners, the weight of the
eye lines, the jaw's outline, the nose's form are the painted-portrait
kernels' next work (`src/paint/portrait-features.ts`,
`portrait-ink.ts`) — and the likeness score has stopped there since the
hand-made rounds too.

## PS-feature set

Photoshop has no photo-to-painted-portrait command. What the line uses:
face parsing and region masks, tone curves as layers, features measured on
the photo, direction-field strokes, line art reconciled by geometry.
