# Field case: roguelike-build art pipeline

[English](README.md) | [中文](README.zh-CN.md)

compo's first field test against real game assets — `D:\work\roguelike-build`
(Phaser 3 roguelike). Two exercises from the agreed shortlist: sprite-sequence
assembly (序列帧组装) and icon variants (图标变体). The game repo was never
touched; assets were imported by copy through `addLayer.imageSource` (per
AGENTS.md rule 3).

## A. Combo strip QA sheet — `strip-spell_qi-seg0.compo`

Reproduces the review strip the game team assembles by hand (`combo-strip-v3.png`
et al.) from `web/public/assets/characters/player/combo/spell_qi/`: 18 frames of
seg0 (side), 256×256 each, into a 4608×256 sheet.

```bash
node scripts/build-strip-ops.cjs <framesDir> seg0_ 18 > strip-ops.json
npx tsx src/cli.ts new cases/roguelike/strip-spell_qi-seg0.compo --width 4608 --height 256
npx tsx src/cli.ts apply  cases/roguelike/strip-spell_qi-seg0.compo cases/roguelike/strip-ops.json
npx tsx src/cli.ts render cases/roguelike/strip-spell_qi-seg0.compo -o cases/roguelike/strip-spell_qi-seg0.png
npx tsx cases/roguelike/scripts/strip-qa.ts  cases/roguelike/strip-spell_qi-seg0.compo 256 18
```

QA output (per frame: coverage, content bounds, mean color):

- No empty frames; coverage 15.0–17.6%, color drift across the segment < 2/255.
- **Hand-off to the game team:** f00's content bottoms out at row **247** while
  f01–f17 all touch the frame bottom (row 255). Windup lift or export drift —
  the numbers don't judge intent, but this is exactly the check their manual
  strips can't produce per-frame.

## B. Elite badge variant sheet — `elite-variants.compo`

One source (`icons/elite/灼烧.png`, CJK filename — imports and renders cleanly
on Windows) × 4 cells, all variation done by **masked adjustment layers**,
nothing baked:

| cell   | stack (bottom→top)                                          | mean rgb (probe)   | note |
|--------|-------------------------------------------------------------|--------------------|------|
| 0      | image only                                                  | 144.8, 84.8, 36.7  | bit-identical to control project |
| 1 locked  | hue-sat sat −100 · exposure −1.2 (mask: cell1)           | 39.4, 39.4, 39.4   | pure gray, ~2.5 stops darker |
| 2 active  | hue-sat sat +25 · exposure +0.35 (mask: cell2)           | 149.5, 103.0, 47.3 | brighter, warmer |
| 3 overcharged | hue-sat sat +60, light −10 (mask: cell3)             | 125.4, 60.0, 5.1   | deep saturated red |

The overcharged cell is the apply → probe → adjust → probe loop in action: the
first take (`sat +50, light +10`) washed out to 152.7, 97.6, 80.9 — HSL
lightness whitens — one `updateLayer` on `adj_over_sat` fixed it without
touching any other layer or re-importing pixels.

## Findings that changed the engine (fixed in this session)

1. **Adjustment layers boosted alpha on semi-transparent pixels.** The old
   implementation composited the adjusted snapshot back with source-over,
   so soft-edge alpha went `a → a + a·(1−a/255)` — visible as coverage creep
   (38.2% → 39.1% on the badge cells) and a violation of format.md's
   "alpha is never touched". Now a per-pixel strength mix
   (`opacity × mask luma`) written back in place; alpha is copied through
   exactly. Two tests pin it.
2. **transform required all of x/y/width/height when present**, forcing agents
   to measure a PNG's natural size before placing it at natural size. All
   fields are now optional (default 0 / natural size), matching what the
   renderer always did. Validator, types, format.md aligned; test added.

Both verified in the field: after the fix every variant cell returned to
exactly 38.2% coverage and the locked cell became perfectly gray.

## Findings — all four addressed in the follow-up commit

- **Pixels import per layer.** → `importImage` stages one file many layers share
  via `imageFile`; `replaceImage` swaps a shared asset in place.
- **No procedural pixels.** → `setMask.fill` / `importImage.fill` synthesize
  masks and solid washes (rect/ellipse shapes, hex colors; mask luma = reveal
  strength) — `scripts/make-cell-masks.cjs` is obsolete.
- **probe takes one region per render.** → `regions[]`: repeatable `--region`
  on the CLI, `regions` on the MCP tool, one render for all of them.
- **Replacing a layer's pixels costs its id.** → `replaceImage` keeps the id,
  transform, mask and blend settings.

## Files

```
scripts/inventory-icons.cjs   icons tree ground truth (names, dims, sizes)
scripts/build-strip-ops.cjs   frames dir + prefix → strip assembly ops batch
scripts/strip-qa.ts           per-frame coverage / bounds / mean via engine API
scripts/make-cell-masks.cjs   hard cell masks for adjustment layers
*.compo/                      the two projects (self-contained, pixels copied in)
*.png                         rendered outputs
```
