# Task card ecom-001 — Taobao main image: white-background product cutout

[Chinese](TASK.zh-CN.md)

**Profession** E-commerce artist (product listing) · **Task type** main-image white-background cutout · **Estimated time** 15 minutes (manual PS)

## Materials

- `materials/product-photo.png` (1000×1000): a product photo shot on location (green
  background, no studio setup).

## Deliverable

`deliverable.png` (800×800):

1. White background (pure white, RGB 255,255,255);
2. The product fully preserved (handle/spout complete, no clipped edges), centered,
   with the longer side occupying about 70–80% of the canvas;
3. A natural drop shadow at the product's base (soft gradient, not hard-edged);
4. No background leftover (not a single green pixel).

## Acceptance instrument (probe-based, not eyeballs)

`npx tsx scripts/task-pilot-accept.ts cases/task-pilot/ecom-001` checks:

1. **Dimensions** exactly 800×800;
2. **Corners pure white**: RGB = (255,255,255) at all four corners (3×3 means);
3. **Subject bbox**: non-white pixels are centered, with the longest side at 0.70–0.80
   of the canvas (±2 percentage points);
4. **Shadow**: a non-white gradient band exists within 60px below the subject's bbox
   (mean < 250 and monotonically lightening);
5. **No background leftover**: a scan across the whole image finds no contiguous
   green-hue (H 90–160°) region larger than 8×8.

Pass = all five hold. Failures are attributed: software defect (fix compo) or
skill defect (train the task card).

## PS-feature set

Subject selection (ML matting), background erasure (layer mask), drop-shadow synthesis
(a soft gradient or layer effects), image resize.
