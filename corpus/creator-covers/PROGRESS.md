# PROGRESS — creator-covers direction 进度与队列

Working rules: the [quality bar](../README.md) + one task at a time, to
completion. Direction doc: [README.md](README.md). Direction opened
2026-11-14 (owner-set queue position ①, priority 100).

## Task queue 任务队列 (serial 串行)

| # | task 任务 | status 状态 | runs 执行 |
|---|---|---|---|
| T01 | 人像大字封面 | **CLOSED 2026-11-14 — 15/15 PASS + human gate PASS** (engine text layers with effects stroke/shadow, `setMask subject` u2net matte, banner ladder 37%→50.0%→PASS with margin; ISSUES #11/#12 engine findings recorded) | T01-cover-personal/runs/RECORDS.md |
| T02 | 全幅剧照封面 | **CLOSED 2026-11-14 — 8/8 PASS + human gate PASS** (full-bleed crop + camera-raw adjustment −0.7EV + translucent 620px numeral 0.32 opacity + shadowed lockup; run1 caught the silent-noop nested-params adjustment → ISSUES #13) | T02-cover-still/runs/RECORDS.md |
| T03 | 知识区封面 | **CLOSED 2026-11-14 — 9/9 PASS + human gate PASS** (full-bleed mountain-lake + bottom scrim + amber series badge + lockup; green on the first effective run — T02's instruments carried over) | T03-cover-knowledge/runs/RECORDS.md |
| T04 | 多比例变体 | **CLOSED 2026-11-14 — 3/3 + BATCH PASS (parsed verdict) + human gate PASS** (900×383 / 200×200 / 1080×1440 re-compositions of the T03 design system; 直排 exposed as CLI-ignored → ISSUES #14 + Track B B7; the grep-verdict lie recurred → parse-based batch check) | T04-cover-ratios/runs/RECORDS.md |
| T05 | A/B 标题变体批 | **CLOSED 2026-11-14 — 4/4 + parsed BATCH PASS + human gate PASS** (one frame, four declared title systems: banner control / gray-white contrast pair / long-quote + underline / badge + question — B's 10-glyph line forced the size-from-budget lesson; instrument NaN was a scaled-canvas mix-up) | T05-ab-variants/runs/RECORDS.md |
| T06 | 小红书竖版 | queued | — |

## Fix queue 待修队列

(none yet)
