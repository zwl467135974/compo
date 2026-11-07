# Task card ecom-003 — 直通车推广图 (paid-ad creative)

[English](TASK.md) | 中文同文（双语合一）。

**Profession** E-commerce artist (paid traffic) · **Task type** 直通车推广图
· **Estimated time** 25 minutes (manual PS)

## Materials (synthetic, in `materials/`)

- `product-cut.png` (400×500, RGBA transparent): the product cutout.
- `bg-a.png` (800×800, warm cream) / `bg-b.png` (800×800, cool blue): the
  two A/B backgrounds.
- `badge-a.png` (red) / `badge-b.png` (amber): the price badges.
- `ribbon-a.png` (teal) / `ribbon-b.png` (purple): the corner ribbons.

## Deliverables

`deliverable-a.png` and `deliverable-b.png` (each 800×800): background,
the product cutout centered (55–75% share), the price badge at the
bottom-right, the corner ribbon at the top-left. Variant B differs from A
in the background, badge and ribbon colors only — the subject placement
is identical.

## Acceptance instrument

`npx tsx scripts/task-accept-ecom003.ts cases/task-corpus/ecom-003` checks
(over BOTH variants):

1. **Dimensions** exactly 800×800;
2. **Subject bbox share** 0.45–0.75 and centered;
3. **Badge color probe**: the bottom-right region carries the variant's
   badge color (A red / B amber);
4. **Ribbon color probe**: the top-left corner carries the variant's
   ribbon color (A teal / B purple);
5. **Variant delta**: the background regions differ between A and B by
   >10 mean, while the subject bbox region is identical (<2).

Pass = all hold (both variants). Failures are attributed: software defect
or skill defect.

## PS-feature set

Subject cutout reuse, A/B variant assembly, price-badge/ribbon overlays,
batch variant production.
