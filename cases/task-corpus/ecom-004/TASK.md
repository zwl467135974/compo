# Task card ecom-004 — SKU 色卡变体 (batch color variants)

[English](TASK.md) | 中文同文（双语合一）。

**Profession** E-commerce artist (product listing) · **Task type** SKU
color variants · **Estimated time** 30 minutes (manual PS)

## Materials (synthetic, in `materials/`)

- `base-product.png` (600×600, RGBA): the product with 4 distinct hue
  regions (red cap, green body, blue base band, yellow knob) — the hue
  rotation is measurable per region.
- `name-strip-{0..5}.png` (600×100): the per-SKU name strips (pseudo-text +
  a distinct number block).

## Deliverables

`sku-{0..5}.png` (each 600×700): the base product hue-rotated by
0°/60°/120°/180°/240°/300° (a hue-saturation adjustment layer), the name
strip below. The geometry (coverage bbox) is identical across all 6; only
the hues rotate.

## Acceptance instrument

`npx tsx scripts/task-accept-ecom004.ts cases/task-corpus/ecom-004` checks:

1. **6 files** exist, each 600×700;
2. **Per-variant hue delta**: the cap region's circular-mean hue in sku-N ≈
   the base cap hue + N×60° (±35° tolerance), for N = 1..5 (sku-0 = base);
3. **Geometry identical**: the non-white coverage bbox identical across all
   6, and the per-variant luma-stddev within 2 of the base (structure kept);
4. **Name strips present**: each variant's strip band carries dark
   pseudo-text and a distinct number-block color.

Pass = all hold. Failures are attributed: software defect or skill defect.

## PS-feature set

Hue/saturation adjustment over a stack, batch variant production, name
strip assembly.
