# T04 — 多比例变体 (multi-ratio variants)

Task card #4 of [creator-covers](../README.md) — the occupation map's
"localized variants ×N" craft: ONE design system (the T03 knowledge
cover: full-bleed scene + scrim + badge + lockup) re-composed per
platform ratio, NOT center-cropped. Three declared variants:

- **公众号首图 900×383** (2.35:1 ultra-wide): peaks band, left scrim +
  one-line title + badge — text left, scene right.
- **公众号次图 200×200** (tiny square): extreme simplification — peak
  center-crop + bottom scrim + 「地理志」 only (the title IS the brand
  at thumbnail size; no badge).
- **视频号竖版 1080×1440** (3:4): height-bound crop + bottom scrim +
  badge + **直排 title** (`direction: "vertical"` — the engine's CJK
  vertical setting; the classic poster move, first exercised here).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-mountain-lake.jpg` (the T03 scene —
  one design system, N ratios)
- **Deliverable 交付物:** `variants/{wide,square,vertical}/deliverable.jpg`
  + per-variant spec + a BATCH verdict

## Acceptance 验收 — `accept/ratios.mjs <variants-root>`

Per variant (all declared in its spec JSON):

| # | clause | value |
|---|---|---|
| 1 | dims | exact per ratio |
| 2 | fingerprint | mapped cover-fit window ≈ the raw (ratio 0.9..1.1 — no tone adjustment) |
| 3 | scrim | the declared scrim window reads ≥ the declared delta under the raw (square: ≥8 on the 40px strip) |
| 4 | title ink | wide ≥10% / square ≥12% / vertical column window ≥12% |
| 5 | badge (wide, vertical only) | amber ≥45% + label ink ≥6% |
| 6 | safe zone | declared boxes inside the per-ratio margin (wide 40 / square 16 / vertical 80) |

BATCH verdict: all three variants PASS (verdict JSON is the contract —
compact `"pass":true`, the T03-export grep lesson).

Human clauses: each ratio is a RE-COMPOSITION (the wide keeps scene
right / text left; the square simplifies to one idea; the vertical
re-balances with the 直排 title) — a center-crop of another ratio fails
the eye. The scene stays the hero in all three.

## Runs 执行

`runs/` — dated dirs (per-variant deliverables + verdicts + batch
verdict), RECORDS.md carries the ladder.
