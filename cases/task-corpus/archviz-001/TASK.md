# Task card archviz-001 — 效果图后期 (archviz post)

[English](TASK.md) | 中文同文（双语合一）。

**Profession** Architectural-visualisation post artist · **Task type**
效果图后期 · **Estimated time** 35 minutes (manual PS)

## Materials (synthetic, in `materials/`)

- `arch-render.png` (900×600): the raw arch render (sky, facade, windows,
  ground).
- `tree.png` / `person.png` (RGBA): the entourage silhouettes (2 trees are
  two placements of `tree.png`; 1 person).
- `vignette.png` (900×600 RGBA): the radial edge-darkening overlay.
- `depth-tint.png` (900×600 RGBA): the bottom-up teal depth tint.
- `analysis-strip.png` (900×80): the sun-analysis diagram strip.

## Deliverable

`deliverable.png` (900×680): the render + entourage (tree at ~(40,280) and
(700,300); person at ~(430,380)) + the vignette + the depth tint + the
analysis strip at the bottom (y 600).

## Acceptance instrument

`npx tsx scripts/task-accept-archviz001.ts cases/task-corpus/archviz-001`
checks:

1. **Dimensions** 900×680;
2. **Entourage placed**: each tree canopy center carries the olive green
   (g dominant, 60<g<200); the person region carries the dark navy;
3. **Vignette**: the corner luminance < 0.85× the center luminance;
4. **Depth tint**: the render's bottom band is bluer (b−r larger) than the
   top band;
5. **Analysis strip**: the strip region carries the diagram bg + ≥2 bar
   colors;
6. **The render's facade kept**: the facade center matches the raw render's
   facade color (the overlays must not wash the subject).

Pass = all hold. Failures are attributed: software defect or skill defect.

## PS-feature set

Multi-layer assembly, RGBA overlay placement, atmosphere (vignette/tint),
analysis annotation strip.
