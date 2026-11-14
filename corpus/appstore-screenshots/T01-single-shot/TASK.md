# T01 — 单截图合成 (single store screenshot composite)

Task card #1 of [appstore-screenshots](../README.md) — the direction's
core composite: brand gradient field + caption block + the app
screenshot in a rounded-corner card with a soft shadow, at the REQUIRED
6.9-inch store size 1290×2796. The archetypes (ref-wechat: brand
gradient + white tagline; ref-netflix: dark gradient + ALL-CAPS caption
+ rounded card) are the acceptance anchors.

The rounded card rides a generator-drawn asset (canvas rounded-clip of
the real appshot — ISSUES #11's workaround pattern; its shadow rides
the layer effect and follows the rounded alpha).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-appshot-lake.jpg` (1242×2208
  pexels — the dev-team capture), archetype references
  `materials/reference/ref-netflix-1.jpg` + `ref-wechat-1.png`
- **Deliverable 交付物:** `deliverable.jpg` — 1290×2796 + `shot-spec.json`

## Design 设计 (declared)

Brand "峰行 PeakWalk" (an outdoor-tracking app): linear gradient top
[24,52,96] → bottom [96,168,200]; caption 记录每一段山路 size 130 white
bold centered y 220; subtitle 离线地图 · 轨迹记录 · 一键分享 size 58
[220,232,240] y 400; card (145, 620, 1000, 1778) rounded r48 + shadow
{90°, d20, blur60, [0,0,20], 0.5} carrying the appshot at scale 0.805
(the card aspect == the input aspect — no crop).

## Acceptance 验收 — `accept/shot.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1290×2796 |
| 2 | brand gradient | probes at 3 declared points ≈ the declared stops (±12) |
| 3 | caption ink | white ≥6% in the caption window |
| 4 | subtitle ink | light ≥4% |
| 5 | card fingerprint | the card's interior window matches the appshot's mapped window Δ≤18 (which crop is shown is pinned by pixels) |
| 6 | corner rounding | a probe inside the card bbox but outside the rounded corner reads BG (not photo); the interior reads photo |
| 7 | card shadow | the strip under the card's bottom edge ≤ bg − 6 luma (the soft shadow landed) |
| 8 | safe zone | caption/card ≥70px margins (geometry) |

Human clauses: the composite reads store-grade (caption hierarchy, card
centering, shadow subtlety) against the two archetype references.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
