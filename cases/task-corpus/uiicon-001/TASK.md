# Task card uiicon-001 — 图标资产三倍导出 (icon export set)

[English](TASK.md) | 中文同文（双语合一）。

**Profession** UI/UX asset producer · **Task type** 图标导出套图
· **Estimated time** 20 minutes (manual PS)

## Materials (synthetic, in `materials/`)

- `gear@1x.png` / `heart@1x.png` / `star@1x.png` / `chat@1x.png` (64×64
  RGBA): four icons with distinct palettes (grey / red / gold / blue).

## Deliverables

12 files: `icons/<name>@{1x,2x,3x}.png` — each icon exported at 64 / 128 /
192 px (the @N× convention), content centered, the palette held.

## Acceptance instrument

`npx tsx scripts/task-accept-uiicon001.ts cases/task-corpus/uiicon-001`
checks:

1. **12 files** at the exact dims (64/128/192);
2. **Pixel alignment**: each icon's content bbox centered ±2 px at every
   size;
3. **Palette held**: each icon's dominant hue consistent across the three
   sizes (the @2x/@3x are the same art scaled, not recolored);
4. **Palettes distinct**: the four icons' dominant hues differ pairwise;
5. **Shape (not full-bleed)**: the corners transparent at @1x.

Pass = all hold. Failures are attributed: software defect or skill defect.

## PS-feature set

Multi-size export sets (导出为 @1x/@2x/@3x), canvas scaling, palette
discipline.
