# Task card print-001 — 印刷海报 (print poster, CMYK build)

[English](TASK.md) | 中文同文（双语合一）。

**Profession** Graphic designer (print) · **Task type** 海报印刷构建
· **Estimated time** 30 minutes (manual PS)

## Materials (synthetic, in `materials/`)

- `poster.png` (794×1123 = A4 @96dpi): the poster design — deep blue
  full-bleed bg, warm title band, image block, body text rows, an
  accent bar touching the left edge.

## Deliverables

1. `deliverable.png` (794×1123): the RGB poster render;
2. `poster-cmyk.tif`: the **CMYK build** (render --cmyk) — the print-ready
   separation.

## Acceptance instrument

`npx tsx scripts/task-accept-print001.ts cases/task-corpus/print-001` checks:

1. **RGB dims** 794×1123;
2. **Full-bleed edges**: the poster's extreme edges carry the bg color (no
   white margin);
3. **CMYK file decodes**: `poster-cmyk.tif` exists, is a valid TIFF, and
   carries **4 samples per pixel** (the CMYK separation);
4. **Ink coverage** (via the python probe): the title band carries heavy
   ink, the paper-ish region lighter, and the total ink stays under the
   press limit;
5. **The accent bar** bleeds off the left edge (the bar color at x=0..2).

Pass = all hold. Failures are attributed: software defect or skill defect.

## PS-feature set

CMYK conversion (the print build), full-bleed layout, ink coverage
discipline.
