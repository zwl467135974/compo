# PROGRESS — photographer-raw-batch direction 进度与队列

Working rules: the [quality bar](../README.md) + one task at a time, to
completion. The direction doc: [README.md](README.md).


**DIRECTION COMPLETE 方向完成 2026-11-14 — 3/3 CLOSED at the owner's
bar.** The photographer's pipeline is end-to-end: ACR-style development
(key-adaptive camera-raw recipes) → batch (one pass, four tonal
characters) → crop+watermark export (declared ratios, © stamp). The
direction's training content includes the full recipe iteration ladders
(read the histogram before the signs; slider coupling on bimodal photos;
per-key declared bands; JPEG-chain codec floors). Next direction per the
occupation map's remaining priority order: 婚纱影楼 (75) / 自媒体封面
(100) / 证件照 (60) — owner orders the sequence.

## Task queue 任务队列 (serial 串行)

| # | task 任务 | status 状态 | runs 执行 |
|---|---|---|---|
| T01 | ACR 式显影配方 | **CLOSED 2026-11-14 — sky + portrait both 9/9 PASS** (key-adaptive recipe: high/low/bimodal tiers + the HSL blue-band mixer; per-key declared bands with mechanisms) | T01-develop/runs/RECORDS.md |
| T02 | 批量同配方 batch | **CLOSED 2026-11-14 — 4/4 PASS** (sky bimodal / portrait low / lake bright-calm / sunset low — the tier table covers four tonal characters; the tier-order bug found and fixed) | T02-batch/runs/RECORDS.md |
| T03 | 裁剪/水印 export | **CLOSED 2026-11-14 — 17/17 PASS, BATCH VERDICT PASS** (declared-ratio crops pinned by placement windows ≤10 double-JPEG floor; the © watermark shadowed white, ink 19-23%) | T03-export/runs/RECORDS.md |

## Fix queue 待修队列

(none yet — the recipe iteration lives in T01's ladder, it is the task)
