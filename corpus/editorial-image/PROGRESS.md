# PROGRESS — editorial-image direction 进度与队列

Working rules: the [quality bar](../README.md) + one task at a time, to
completion. Direction doc: [README.md](README.md). Direction opened
2026-11-15 (the 48 tier's second card, priority 48).

## Task queue 任务队列 (serial 串行)

| # | task 任务 | status 状态 | runs 执行 |
|---|---|---|---|
| T01 | 归一化批 + 署名条 | **CLOSED 2026-11-15 — 3/3 + unify + parsed BATCH PASS + human gate PASS** (the wire register via 5 runs of measured WB/luma calibration: the temperature response is image-dependent at 2.9-3.8 R-B/step; the spread band re-declared [110,190] with the mechanism — the wire look evens COLOR/EXPOSURE, not the scenes' native drama; the clipping delta vs the source's own clip) | T01-normalize/runs/RECORDS.md |
| T02 | 版式裁剪 | **CLOSED 2026-11-15 — 4/4 + parsed BATCH PASS + human gate PASS** (16:9 / 1:1 / 4:5 crops from the two normalized photos, each with the declared crop window + the mapped fingerprint pinning the placement and the content; first-run green — the simplest card shape in the campaign so far) | T02-crops/runs/RECORDS.md |
| T03 | 图文版式 | **CLOSED 2026-11-15 — 7/7 + human gate PASS, DIRECTION COMPLETE 3/3** (the 图文 plate: the skyline photo band + the headline/body/credit as engine text layers. Run 1 FAIL 4/7 → run 2 PASS: the ops assembly must spread the full SPEC object, never re-type fields (the headline lost its `y`); the layout arithmetic (rows × leading + band) checked BEFORE declaring (body line 2 declared off-canvas); THE FIT-MAPPING LESSON — the accept's fingerprint divided y0 by the scale (`(y0+page)/s`) while the photoband was drawn `y0 + page/s`, a 20-row systematic offset only the fingerprint could pin; the mapping formula is written once, shared by generator and instrument) | T03-photo-text/runs/RECORDS.md |

## Fix queue 待修队列

(none yet)

**DIRECTION COMPLETE (2026-11-15)** — 3/3: one wire register across two
opposite-native photos, the fingerprint-pinned layout crops, the 图文
text plate. The <60 tier's second card closed.
