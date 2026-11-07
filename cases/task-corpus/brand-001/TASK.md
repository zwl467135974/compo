# Task card brand-001 — 品牌/VI (brand identity mockups)

[English](TASK.md) | 中文同文（双语合一）。

**Profession** Brand/VI designer · **Task type** 标志精修 + 文具样机
· **Estimated time** 35 minutes (manual PS)

## Materials (synthetic, in `materials/`)

- `logo-raw.png` (280×160 RGBA): the raster logo with rough edges;
- `logo-refined.png`: the refined version (median+smooth, re-crisped
  wordmark) — the refine step the card exercises;
- `card-paper.png` (1050×600 = 3.5×2in @300): the business-card blank with
  pseudo-contact rows;
- `letter-paper.png` (794×1123): the letterhead blank with body text and a
  footer rule.

## Deliverables

1. `business-card.png` (1050×600): the **refined** logo placed at (60, 60),
   scale 0.6;
2. `letterhead.png` (794×1123): the **refined** logo placed centered at the
   top (y 60), scale 0.55.

## Acceptance instrument

`npx tsx scripts/task-accept-brand001.ts cases/task-corpus/brand-001`
checks:

1. **Dims** per mockup;
2. **Logo placement**: the logo's dominant blue present at the expected
   position on both mockups (the palette probe);
3. **The refined logo used**: the placed logo's edge contrast is LOW (the
   median-smoothed edges) — distinguishable from the raw's harder edges;
4. **Text bands present** on both mockups (the contact rows / body text).

Pass = all hold. Failures are attributed: software defect or skill defect.

## PS-feature set

Raster logo refine (median/smart smoothing), mockup assembly, palette
placement discipline.
