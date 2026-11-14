# T02 — 设备尺寸套装 (device-size set)

Task card #2 of [appstore-screenshots](../README.md) — ONE design (the
T01 composite) delivered at the store's size matrix: **1290×2796** (the
required 6.9") + **1320×2868** (same-aspect scale ×1.023) + **1242×2208**
(6.5", wider ratio → re-composition) + **2064×2752** (13" iPad, aspect
0.75 → a genuine re-composition; the card cover-crops the appshot
upper-weighted). The sizes each carry their own declared spec; the
instrument runs the shared clause set per variant + a parsed batch
verdict.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-appshot-lake.jpg` + the T01 design
  system
- **Deliverable 交付物:** `variants/{s69,s69b,s65,ipad}/deliverable.jpg`
  + per-variant spec + a parsed batch verdict

## Acceptance 验收 — `accept/set.mjs <variants-root>`

Per variant (declared in its spec; the gradient-at-Y interpolation and
local baselines are computed from the declared stops — the T01
baselines lesson baked in):

| # | clause | value |
|---|---|---|
| 1 | dims | exact per size |
| 2 | brand gradient ×3 | top / bottom / mid probes vs the lerp(±12) — probe zones in the left margin, clear of the card |
| 3 | caption ink | white ≥6% |
| 4 | subtitle ink | ≥4% |
| 5 | card fingerprint | interior window vs the input mapped through the card's fit Δ≤18 |
| 6 | corner + shadow | corner probe reads gradient-at-Y ±30; the strip under the card ≤ local-bg −6 |
| 7 | safe zone | card + caption boxes ≥70px margins (geometry) |

BATCH verdict: parsed from the JSON's top-level pass (never grepped).

Human clauses: the four sizes read as ONE campaign (same brand field,
same hierarchy) with the iPad reading as a re-composition, not a
stretch — against the archetypes, image by image.

## Runs 执行

`runs/` — dated dirs (per-size deliverables + verdicts + batch),
RECORDS.md carries the ladder.
