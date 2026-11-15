# T01 — 三底规格照 (three-bg spec photos)

Task card #1 of [id-photo](../README.md) — the standard-set craft: ONE
portrait → the ML matte → THREE spec crops at 一寸 885×1239 (295×413 @3×)
on the three declared bg colors (白 [255,255,255] · 蓝 [67,142,219] · 红
[201,40,45]), with the head-proportion band (the crown ∈ [8%, 18%] of
the photo height) and the edge judged at zoom (no halo, no bg residue on
the hair against the NEW bg).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-man-gray.jpg` (1600×2400, the
  classic ID composition)
- **Deliverable 交付物:** `photos/{white,blue,red}/deliverable.jpg` ×3
  + `spec.json`

## Design 设计 (declared)

setMask subject t0.35 f2 on the raw; the spec-crop geometry: the head
(crown raw y≈270, chin raw y≈1230, center x≈800) placed at the crown
band — the crop region 1106×1548 at (247, 84), scale 0.8 → 885×1239.
Three versions over the declared bg fills.

## Acceptance 验收 — `accept/three.mjs <photos-root>`

Per version:

| # | clause | value |
|---|---|---|
| 1 | dims | 885×1239 |
| 2 | bg color | 4 corner-probes ≈ the declared bg ±12 (white: ≥250) |
| 3 | face fingerprint ×2 | forehead + chin windows vs the raw mapped mean Δ≤10 |
| 4 | crown band | the first non-bg px down the center column ∈ [8%, 20%] of the height |
| 5 | no white fringe | on the blue/red: the head's side edges (±10px of the matte boundary at the crown/cheek rows) contain no ≥240-luma px |
| 6 | face intact | the glasses/eyes window energy ≥ 0.85× the raw's |

BATCH verdict parsed. Human clauses: at zoom the hair edges read clean
against the new bg (no halo, no bg-gray residue in the hair); the head
sits at the standard proportion; the three versions read as one
session.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
