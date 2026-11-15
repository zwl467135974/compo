# PROGRESS — id-photo direction 进度与队列

Working rules: the [quality bar](../README.md) + one task at a time, to
completion. Direction doc: [README.md](README.md). Direction opened
2026-11-15 (the 60 tier's third card, priority 60).

## Task queue 任务队列 (serial 串行)

| # | task 任务 | status 状态 | runs 执行 |
|---|---|---|---|
| T01 | 三底规格照 | **CLOSED 2026-11-15 — 3/3 + human gate PASS** (the ML matte + the spec-crop geometry + the three declared bg fills at 一寸 885×1239 (295×413 @3×); the crown-band clause measured the head proportion standard; the fringe detector caught 0 white-bg residue on blue/red; the unasserted-patch lesson struck three times in one round) | T01-three-bg/runs/RECORDS.md |
| T02 | 冲印排版 | **CLOSED 2026-11-15 — 21/21 + human gate PASS** (the blue spec tiled 4×2 on the 6-inch sheet, guide-free gutters; the gutter bands sample STRICTLY inside the 20px gutters — the boundary-centered bands read the cells they exclude; the single-project instrument shape for a single-sheet card) | T02-print-tiling/runs/RECORDS.md |
| T03 | 双人批量 | **CLOSED 2026-11-15 — 6/6 + parsed BATCH PASS + human gate PASS** (two subjects × three bg colors in one pass; per-subject declared crop geometry AND bg-probe placement — the woman's wavy hair reaches the right frame edge below 0.2H so her right probe sits at 0.16H; the bottom corners are subject by design) | T03-two-subjects/runs/RECORDS.md |

## Fix queue 待修队列

**DIRECTION COMPLETE 方向完成 2026-11-15 — 3/3 CLOSED at the owner's
bar.** The 证件照 pipeline is end-to-end: 三底规格照 (the ML matte +
three declared bg standards + the head-proportion crown band) → 冲印
排版 (the blue spec tiled 4×2 on the 6-inch sheet, guide-free gutters)
→ 双人批量 (two subjects × three bgs, per-subject declared geometry and
probe placement). The direction's standardization thesis delivered:
every band declares its GB-style value, the instruments measure at the
declared geometry, and the human gates caught what the bands could not
(the layout breaks, the hair-extent probe placements). Next per the
owner queue: 技术文档 (60) — the 60 tier's LAST direction.
