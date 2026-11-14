# PROGRESS — appstore-screenshots direction 进度与队列

Working rules: the [quality bar](../README.md) + one task at a time, to
completion. Direction doc: [README.md](README.md). Direction opened
2026-11-14 (owner-set queue position ②, priority 75, the map's
"fast first win").

## Task queue 任务队列 (serial 串行)

| # | task 任务 | status 状态 | runs 执行 |
|---|---|---|---|
| T01 | 单截图合成 | **CLOSED 2026-11-14 — 10/10 + human gate PASS** (brand gradient + caption block + rounded card with the real appshot at the required 1290×2796; run1 FAIL 7/10 was three instrument baselines — probe zones are geometry, corner/shadow baselines are the LOCAL ramp not the global mean) | T01-single-shot/runs/RECORDS.md |
| T02 | 设备尺寸套装 | **CLOSED 2026-11-14 — 4/4 + parsed BATCH PASS + human gate PASS** (1290×2796 / 1320×2868 / 1242×2208 / 2064×2752; the caption geometry measures INK extents not raster boxes; the iPad's upscale regime declared its own fingerprint budget) | T02-device-set/runs/RECORDS.md |
| T03 | 文案 A/B 批 | **CLOSED 2026-11-14 — 4/4 + parsed BATCH PASS + human gate PASS** (four value props over one frame: feature line / community pull / action-first / release note with the NEW·V3 badge; the human gate caught the wrapped label the ink clause counted as intact) | T03-caption-ab/runs/RECORDS.md |

## Fix queue 待修队列

**DIRECTION COMPLETE 方向完成 2026-11-14 — 3/3 CLOSED at the owner's
bar.** The store pipeline is end-to-end: single composite (1290×2796:
brand gradient + caption block + rounded card) → device-size set (four
sizes incl. the iPad re-composition) → caption A/B batch (four value
props, one frame). The direction's training content: the store
conventions read off real screenshots, the instrument-baseline
discipline (probe zones are geometry; local ramps, not global means;
ink extents, not raster boxes; resample regimes split budgets), the
parsed batch verdicts, and the human-gate catches (the wrapped label).
Next per the owner queue: wedding-studio (75) — the craft-judgment
stress test.
