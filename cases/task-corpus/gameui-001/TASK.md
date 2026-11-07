# Task card gameui-001 — 游戏UI (game UI set)

[English](TASK.md) | 中文同文（双语合一）。

**Profession** Game-UI artist · **Task type** 框架九宫格 + HUD ·
**Estimated time** 25 minutes (manual PS)

## Materials (synthetic, in `materials/`)

- `frame-9slice.png` (96×96, corners 24): the source frame (rounded metal,
  corner rivets, distinct edge/center treatments);
- `frame-{tl,tm,tr,ml,mm,mr,bl,bm,br}.png`: the 9 pre-cropped pieces;
- `hud-track.png` (240×36) / `hud-fill.png` (170×36): the HUD bar pieces.

## Deliverables

1. `frame-300x200.png`: the 9-slice frame assembled at 300×200 — the 4
   corners UNSCALED at the corners, the edges stretched along their axis,
   the center stretched both ways;
2. `hud.png` (240×36): the track + the fill segment.

## Acceptance instrument

`npx tsx scripts/task-accept-gameui001.ts cases/task-corpus/gameui-001`
checks:

1. **Dims**: the frame 300×200, the HUD 240×36;
2. **Corners intact**: each 24×24 corner of the assembled frame matches the
   source corner EXACTLY (the rivet positions byte-close);
3. **Edge stretch**: the top edge's middle row matches the source top-middle
   row (stretched, not resampled);
4. **HUD**: the track + the fill both present, the fill's left segment
   carries the green, the track's right end stays dark.

Pass = all hold. Failures are attributed: software defect or skill defect.

## PS-feature set

9-slice manual assembly (the PS workflow pre-dates 9-slice export:
duplicate+slice+place), HUD bar assembly.
