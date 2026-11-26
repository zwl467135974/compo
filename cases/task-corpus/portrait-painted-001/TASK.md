# Task card portrait-painted-001 — Photo → painted portrait

[English](TASK.md) | [中文](TASK.zh-CN.md)

**Profession** Portrait / character paint artist · **Task type** measured photo
reconstruction · **Estimated time** one deep-study session (the source run was
2026-11-20 → 2026-11-24).

## Materials

The card keeps a small, reproducible material set under `materials/`:

- `portrait-base.png` (1424×1796): the source photo used for measurement.
- `skin.region.png`, `hair.region.png`, `cloth.region.png`: the measured region
  masks, at document resolution. The acceptance script erodes them by 3, 4 and
  3 px before sampling so silhouette antialiasing is not scored as paint tone.
- `cold-review-current.png`: the prepared side-by-side sheet for a cold judge.

`deliverable.png` is the tracked output of the existing painted portrait line.
The source project is `demo/portrait.compo/`; the stage notes and scripts are
in `demo/paint/`.

## Deliverable

A painted portrait at the source canvas size. The output is palette colours,
measured masks, features and seeded strokes; the photo is read for measurement,
not copied as the painted pixels. The current tracked output is the result of
the region → tone curve → measured features → direction-field stroke → ink
stages.

## Acceptance instrument

Run:

```sh
npx tsx scripts/task-accept-portrait-painted001.ts cases/task-corpus/portrait-painted-001
```

The numeric instrument must pass all 8 checks:

1. the output is exactly 1424×1796;
2. source and output dimensions agree;
3. the eroded skin mask is present and its mean absolute RGB difference is
   ≤6.5/255;
4. the eroded hair mask is present and its mean absolute RGB difference is
   ≤6/255;
5. the eroded cloth mask is present and its mean absolute RGB difference is
   ≤4/255;
6–8. the three mask dimensions are the document dimensions and the report
   records each sample count and signed RGB delta.

The current run is **PASS 8/8**: skin 5.59 (signed +0.2, −1.2, −0.3), hair
4.64 (+0.7, +0.6, +1.1), cloth 2.67 (+0.6, +0.4, +0.8), all out of 255.

The aesthetic half is a cold-judge pass over `cold-review-current.png`. The
2026-11-24 study recorded the final scored rounds as 55/45/38 (likeness /
features / craft); the last mechanical fix round was not rescored because the
owner asked the work to be finished. The judge must be told only to compare the
photo and painting, name concrete defects, and separate a visual hypothesis
from a measurement. Its report is evidence, not a replacement for the pixel
instrument.

## Replication status

This card records the calibrated output and its acceptance evidence. The full
§5 replication line is **still open**: the current portrait was assembled by
the staged `demo/paint/` scripts and existing project operations, rather than
one `compo` photo→portrait command. `faceParse` can provide the missing semantic
input, but the installer resource decision for `models/face-parse-r18.onnx`
is still owner/license-gated. No model is downloaded or silently packaged by
this card.

Failures are attributed as software defect or skill defect, following the task
corpus rules. The card is complete as a reproducible acceptance record; it does
not claim the §5 product capability until the parameterized replication line
and owner in-editor review loop are both run.

## PS-feature set

Face parsing and region masks, tone curves as layers, measured features,
direction-field strokes, line-art reconciliation, probes and a cold visual
review.
