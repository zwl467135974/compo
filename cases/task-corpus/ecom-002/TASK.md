# Task card ecom-002 — 详情页拼图 (detail-page assembly)

[English](TASK.md) | 中文同文（双语合一）。

**Profession** E-commerce artist (product listing) · **Task type** detail-page
assembly · **Estimated time** 40 minutes (manual PS)

## Materials (synthetic, in `materials/`)

- `hero.png` (790×420): hero module — product silhouette on a warm gradient
  with a pseudo-title band.
- `detail-a.png` (790×260): detail crop A — weave texture + caption row.
- `detail-b.png` (790×260): detail crop B — dark alternate view + caption.
- `spec-strip.png` (790×160): spec table strip (4 rows).
- `cta-band.png` (790×120): CTA band with the action button.

## Deliverable

`deliverable.png` (790×1320): the five modules stacked in order — hero (y 0),
detail-a (420), detail-b (680), spec (940), CTA (1100) — seamless (no white
gaps between modules).

## Acceptance instrument (probe-based)

`npx tsx scripts/task-accept-ecom002.ts cases/task-corpus/ecom-002` checks:

1. **Dimensions** exactly 790×1320;
2. **Module order**: the color signature of each module band matches at its
   expected y-range (hero warm-light at y≈100, detail-a light weave at
   y≈550, detail-b dark at y≈810, spec near-white at y≈1020, CTA red at
   y≈1160);
3. **Seam continuity**: no all-white rows at the four module boundaries;
4. **Text bands present**: each module's pseudo-text rows (dark pixels within
   the caption rectangles).

Pass = all hold. Failures are attributed: software defect or skill defect.

## PS-feature set

Canvas sizing, multi-image placement, layer order, long-page assembly.
