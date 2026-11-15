# id-photo — 证件照 direction (deep-study + task inventory)

Direction #10 of the corpus campaign — the 60 tier's third card
(priority 60, scale 3 × freq 5, cov 4): "fully standardized — natural
agent territory". The craft: subject matte → 换底 (bg swap to the
declared standard color) → spec crop (一寸/二寸 with the
head-proportion bands) → print tiling (8-up on 6-inch).

[English](README.md) | 中文同文（双语合一）。

## Spec digest 规范摘要 (2026-11-15 first cut)

- 规格: 一寸 295×413 px (25×35mm) · 二寸 413×579 (35×49mm); print
  sheets: 6-inch (1800×1200) tiles 一寸 8-up.
- 底色: 白底 [255,255,255] · 蓝底 ≈ [67,142,219] · 红底 ≈ [201,40,45]
  (the declared standards; the instrument measures the corners ±12).
- The head-proportion bands: the crown ∈ [8%, 18%] of the photo height;
  the head occupies ~55-70%.
- The matte is the core engine surface — and T01 already measured its
  limits (near-bg luma): the ID inputs here sit on plain gray/white
  walls where the matte works, and the bg swap RE-DRAWS the entire bg
  (the declared color), so edge residues read against the new bg.

## Task inventory 任务清单 (serial)

| # | task 任务 | craft 工艺 | engine surface |
|---|---|---|---|
| T01 | 三底规格照 | one portrait → 白/蓝/红 three spec crops (一寸×3) | setMask subject, spec-crop geometry, bg probes |
| T02 | 冲印排版 | 一寸 8-up on the 6-inch sheet | tiling geometry |
| T03 | 双人批量 | two subjects × three bg colors, one pass | batch |

## Quality bar 质量标准

[corpus/README.md](../README.md) — the owner's 7-clause bar. The
standardization thesis: every band declares its GB-style value; the
edges judge at zoom (no halo, no bg residue on the hair).
