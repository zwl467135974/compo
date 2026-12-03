# Task card portrait-painted-001 — photo → painted portrait

[English](TASK.md) | [中文](TASK.zh-CN.md)

**Profession** Portrait / character paint artist · **Task type** a photo
becomes a painted portrait that keeps the face, **through compo** ·
**Estimated time** one command, about forty seconds on 1424×1796 (the same
portrait took the hand-made line eleven days)

This is the closing card of the iteration list (§5,
`docs/compo-iteration-list-2026-11-24.md`): the list closes when the
replication line can be re-run through compo, not around it.

## Materials (in `materials/`)

- `portrait-base.png` (1424×1796): the original photo, for measurement only
- `skin.region.png`, `hair.region.png`, `cloth.region.png`: the three region
  masks at document resolution — the instrument samples inside them (eroded
  by 3, 4 and 3 px; the contour's anti-aliasing is not the painting's tone)
- `cold-review-current.png`: the side-by-side sheet prepared for the cold
  judges — the photo and this deliverable, the bust and the face

The line art that goes with the photo is the reference project's `ink` layer
(`proj/images/ink.png`): the generator's lines with the owner's hand-drawn
corrections merged in — the product of an editor session.

## Deliverable

`deliverable.png` (1424×1796): a painted portrait — the photo's own values
and colour as flat layers, strokes in the photo's own tones, the line art
hidden under the painting, and over the eyes a designed detail (the lid's
line and its lashes, the iris with its reflections — the detail stage,
2026-11-29). No photo pixel is copied: every field the layers
are cut from is a mean over a neighbourhood of the photo.

## How the reference solution was made

```sh
npx tsx scripts/painted-portrait-clean.ts cases/task-corpus/portrait-painted-001   # the clean project: paper, photo, ink
compo painted-portrait proj portrait.json --print     # the batch itself, not run (reference-ops.json)
compo painted-portrait proj portrait.json             # run it: 13 ops with the parse, every layer with its recipe
compo render proj -o deliverable.png
```

`portrait.json` holds what is true of **this one** photograph: the box round
the subject that parses cleanly, and where to probe the subject's bottom row.
Since 2026-11-29 that is all of it — the jewellery points, the garment's hue
and the line-art boxes the solution of 11-27 needed are painted by the glaze
now. Everything else — how wide a stroke, how wide the low-pass, a stop every
how many levels — is a kernel default, measured on the portrait line.
`proj` is the project after the command has run (54 layers): open it in the
editor and review the painting layer by layer — every made layer carries its
recipe (the layer's context menu, 配方…) and re-runs exactly. To run it all
again, reset the project first with `scripts/painted-portrait-clean.ts` (the
one script that may delete under this card); the looking glass the line is
read with is `scripts/painted-portrait-*.ts` (crops, the photo's pixels as
numbers, the eyes measured, a detail tried without a layer, the judges'
sheet, the numbers).

`hand-made.png` is the baseline for the numbers and for the judges: the same
portrait as `demo/paint/` painted it by hand
(`demo/genesis-face/live-look-full.png`).

## Acceptance

**1. Numbers.** `npx tsx scripts/task-accept-portrait-painted001.ts cases/task-corpus/portrait-painted-001`
— 8 items, all must pass:

1. the output is exactly 1424×1796, the photo's own size;
2. the skin region (eroded) differs from the photo by a mean absolute RGB
   difference ≤ 6.5/255;
3. the hair ≤ 6/255;
4. the top ≤ 4/255.

The thresholds are the hand-made version's own numbers with some room (it
measured 5.59, 4.64, 2.67): a painting that keeps colour as well as the hand
did passes.

**2. Cold judges.** Readers who know nothing, told nothing of how either
picture was made, each look at the photo beside **one** painting — the whole
bust and the face — and grade likeness, features and craft 0–100 each, and
name the three worst problems. Read-only, a word limit, a fixed form: a judge
is a reader, not an operator (docs/coloring-retrospective-2026-11-24.md).
**This painting stands with the baseline when the three category means are
within 10 points of its** — judged in the same round, the same sheets and
form. A judge's estimate is a hypothesis, not a measurement: before a shape
is changed for one sentence of a judge's, measure the photo.

## Where the reference solution stands (closed 2026-12-03)

**Numbers: PASS 8/8** — after switching the batch's four stroke ops to the
unified paint engine (`bake: "native"`, 2026-11-30), the final deliverable
measures **skin 1.24, hair 3.54, top 1.77** (mean |ΔRGB| of 255; thresholds
6.5 / 6 / 4; the hand-made baseline 5.59 / 4.64 / 2.67; the pre-switch
density-brush pass of 11-29 measured 1.09 / 2.77 / 1.53; this card's
solution of 11-27 6.28 / 4.49 / 2.62). `materials/cold-review-current.png`
now matches this final paint-engine deliverable.

**Line status: closed (2026-12-03).** Pure photo-to-painted-portrait
replication is complete on both surfaces (one-command CLI/MCP batch ~40 s,
editor `图层 › 手绘肖像…` verified in dev and packaged Tauri, unified paint
engine, PASS 8/8). Per the owner's call, the lash/liner weight stays at the
current draft-5 defaults; further lips/brows/hairline pixel-detail stages
and a 2× hi-res card are intentionally not pursued (open-ended creative
secondary-creation rather than a compo product gap).

**Cold judges: three rounds, four read-only readers a round, two a picture,
the same sheets and form.** The baseline was judged again in every round, so
that each comparison is within one round:

| round | what this deliverable was | hand-made baseline | this deliverable |
|---|---|---|---|
| 1 | a plain low-pass, thin skin strokes, the line art kept | 68, 60 / 64, 55 / 62, 60 → **64 / 59.5 / 61** | 90, 88 / 82, 80 / 68, 70 → **89 / 81 / 69** |
| 2 | the edge-preserving low-pass, broad strokes, no line art | 60, 70 / 50, 62 / 48, 63 → **65 / 56 / 55.5** | 87, 88 / 79, 80 / 76, 58 → **87.5 / 79.5 / 67** |
| 3 | strokes kept off the form shadows — **this deliverable** | 74, 55 / 63, 40 / 60, 45 → **64.5 / 51.5 / 52.5** | 84, 82 / 77, 72 / 71, 68 → **83 / 74.5 / 69.5** |

(cells: likeness / features / craft; a, b = the two readers.) Every category
is above the baseline's in every round — likeness by about 21, features by
about 23, craft by about 13 — and every category is within 10 of the 11-27
solution's 60 / 56.5 / 60 or above it. Two readers a picture is few, and the
scores move ±5 between rounds on the same picture: round 3's is the closest
of the three to the photo by every measure, and scored lowest on likeness.
Say it plainly, as the 11-27 round did: the "within 10" line was set after a
round had been read; this is a calibration, not a blind test.

**What the four readers of round 3 named on this deliverable:**

1. too few strokes — "smoothed skin, a filter rather than a hand-painted
   picture" (both readers); the hair "in sheets, without strands"; the top
   "flat";
2. "the face wide and round, the chin not pointed";
3. "the eyes big and round, the eye lines heavy, the brows thick"; "the mouth
   wider, its smile weaker".

**The eyes' detail (2026-11-29, late night): five rounds, four readers a
round, on this deliverable with the detail, no baseline in the round.**
Likeness 85–91, features 71–79, craft 67–71 (means of four; the readers'
noise between rounds is ±5): no measurable change from round 3 above.
What moved is the stage's own defect — the first draft's lashes (a band 9
px thick, 35 lashes at 0.8) were four of four readers' worst problem ("a
clump of black spikes at the outer corner"); softened over four drafts
(lashes out of the middle of the band, thinner, a dark brown; the band and
the lid's line in the photo's own lash colour), the fifth draft's lashes are
the worst problem of none and a lower mention of three. The photo's right
lid is the heavier (band 7.8 against 6.7 px): the same strokes on both eyes
widened that until the band was capped at each eye's own median. What the
readers still name is the glaze stage's: the face's width, the nose, the
lips, the hair's outline, the brows. (ROADMAP, 2026-11-29, late night.)

## Attribution

(1) is the trade this round chose, on the owner's words ("几乎一样"): the
more visible the strokes, the further the picture is from the photo — a thin
long stroke on smooth skin reads as a wrinkle (round 1: "extra wrinkles on
the forehead"). Where the hand should show more is the owner's to decide;
the knobs are named in the manual page. (2) and (3) were measured before
anything was changed for them, and were not found: the face's outline row by
row within 0–2 px of the photo's (the lips' width within 1–2 px), and each
feature's dark pixels within ±4 % of the photo's at three darkness cuts.
They are recorded as the readers said them, not smoothed away as noise —
and not chased.

## Photoshop feature set

Photoshop has no photo-to-painted-portrait command. What this line uses: the
face parse and region masks, flat value layers with multiply / screen colour
glazes, strokes along a measured direction field, a line art reconciled by
geometry (where a region is left for it), and an eye measured to the pixel
with its detail designed on what was measured — lashes that are strokes,
not in the file.
