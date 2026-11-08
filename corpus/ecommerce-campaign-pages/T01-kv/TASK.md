# T01 — 首屏 KV banner (first-screen KV)

Task card #1 of [ecommerce-campaign-pages](../README.md). Status:
**card + generator + instrument landed 2026-11-09; first run same day.**

The festive key that sells the whole campaign: a 750×600 mobile KV with
the gold 鎏金 type lockup (main title + date line + benefit line) over a
deep-red gradient with a radial gold glow, and the product hero
lower-right with a straight-down shadow. The type carries the campaign
style: vertical gold gradient (light→dark), dark stroke, warm glow —
agent-side rasterized with the live text spec paired (the F11 pattern).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the listing direction's defringed transparent cutout
  (reused per the materials plan) + the 618 copy (declared in the
  generator config)
- **Deliverable 交付物:** `<material-stem>.jpg`, exactly 750×600

## Acceptance 验收 — `../accept/kv.mjs` (declared-spec verification)

| # | clause | value |
|---|---|---|
| 1 | format + canvas | JPEG, exactly 750×600 |
| 2 | bg bands | top/bottom band means == declared (≤ 6/channel) |
| 3 | glow | the declared glow center region mean ≥ corners + strength/3 |
| 4 | gold title ink | the title slot's luminance spread p95−p5 ≥ 60 |
| 5 | gold title color | ≥ 60% of the slot's ink px in the declared gold hue band (35–55°) |
| 6 | gold gradient direction | the ink's upper-half mean V > lower-half mean V (light→dark downward) |
| 7 | date + benefit ink | each slot's spread ≥ 60 |
| 8 | product presence | the product slot's non-bg share ≥ 15% |
| 9 | product shadow | the band under the product's mean < the bg mean at the same rows by ≥ 6 |
| 10 | margins | visible content ≥ 8px inside every edge |

Human clauses (the [quality bar](../README.md)): the 鎏金 type reads as
gold (not flat yellow, not outline-only); the product edge is clean on
the red (the defringe holds); the lockup is balanced (the owner gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`runs/RECORDS.md`.
