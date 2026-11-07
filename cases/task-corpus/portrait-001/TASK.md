# Task card portrait-001 — 人像基础精修 (portrait basics)

[English](TASK.md) | 中文同文（双语合一）。

**Profession** Portrait retoucher (studio volume) · **Task type** 基础精修
· **Estimated time** 30 minutes (manual PS)

## Materials (synthetic, in `materials/`)

- `portrait-base.png` (600×800): the face-proxy — freckled skin (high-freq
  noise + dark freckle dots on the cheeks), eyes/brows/lips with hard edges,
  hair and shoulders. The scene is framed wider than the ID crop.

## Deliverable

`deliverable.png` (480×640, the 3:4 ID-photo crop — the portrait placed at
1.35× centered on the face): **skin-smoothed** (denoise-nlm over the whole
frame), a slight exposure lift (+0.15), the eyes/lips edges KEPT.

## Acceptance instrument (probe-based, the aesthetic proxy)

`npx tsx scripts/task-accept-portrait001.ts cases/task-corpus/portrait-001`
compares the deliverable against the base through the crop mapping
(base(x,y) ↔ deliverable((x·1.35−105), (y·1.35−80))):

1. **Dimensions** exactly 480×640;
2. **Skin smoothed**: the cheek regions' high-frequency energy (Laplacian
   mean) drops to ≤ 0.75× the **no-adjustment composite's** (the base
   placed through the same crop mapping with no adjustment layers — the
   1.35× upscale's own resampling already reaches 0.41× of the raw base,
   so the raw base is not the comparable frame);
3. **Structure kept**: the eye/lip regions' dark-pixel density stays within
   ±25% of the base's (the hard edges survive the smoothing);
4. **Exposure lifted**: the face-region mean luminance rises by 4–25
   (the +0.15 stop);
5. **No visible clipping**: ≤ 0.01% of the face pixels exceed 254 (the
   eye catchlights are specular and legitimately saturate — zero
   tolerance fails every honest lift).

Pass = all hold. Failures are attributed: software defect or skill defect.
Criterion 2 IS the aesthetic-acceptance proxy this card pilots (the
skin-texture metric).

## PS-feature set

Denoise-NLM (Reduce Noise), exposure, ID-photo crop composition.
