# T02 — 标注特写图 (annotated detail crop)

Task card #2 of [tech-docs](../README.md) — the callout craft: a detail
crop of the light-rebuild hero with THREE numbered callout chips, LEADER
LINES from each chip to its feature, and captions. The documentation
plate's zoom standard: the leader lines are thin, straight, and land ON
the feature; the chips don't cover the features they point at.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the T03 light-rebuild hero (`T03-light-rebuild/runs/2026-11-15/deliverable.jpg`,
  1290×1290) — the detail crop (900×900) centered on the dial/bracelet
- **Deliverable 交付物:** `deliverable.jpg` — 900×900 + `callout-spec.json`

## Design 设计 (declared)

Detail crop (600, 300, 900, 900) of the hero. Three callouts declared
{chip at a margin position, feature point on the watch, caption}:
1. 表冠 (745→ the crown) — chip top-right
2. 表链 (300→ the bracelet links) — chip bottom-left
3. 表盘 (600→ the dial) — chip bottom-right
Leader lines: 2px [60,60,66] from each chip edge to its feature point.
Captions: size 30 gray under each chip.

## Acceptance 验收 — `accept/callout.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 900×900 |
| 2 | base fingerprint | the detail vs the hero's mapped crop, mean Δ≤10 |
| 3 | chips ×3 | green share ≥40% + white numeral ink ≥4% per chip window |
| 4 | leader lines ×3 | dark ink ≥55% along each declared line path (2px strokes sampled) |
| 5 | captions ×3 | gray ink ≥3% per caption window |
| 6 | feature unobstructed | the window around each feature point reads watch (not chip-green) — the chip doesn't cover what it points at |

Human clauses: the callouts read as documentation (the lines land ON
the features, the chips readable, the captions explain) — image by
image.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
