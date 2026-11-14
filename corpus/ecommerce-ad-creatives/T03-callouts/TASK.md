# T03 — 卖点强化 callout chips

Task card #3 of [ecommerce-ad-creatives](../README.md) — the direction's
last card. Status: **card + tooling landed 2026-11-14 (autonomous round).**

The annotated hero: the product at center, and the selling points
ANNOTATED ON it — callout chips (colored pill + bold title + thin sub
line) alternating left/right, each connected to an anchor dot on the
product by a leader line. The reference (`../materials/reference/web/callout-poster-ref.jpeg`)
shows the grammar: 远距离拾音/无线传输/彩屏显示/长效续航 labels pinned to
the product's features. Copy here: 主动降噪 / 40小时续航 / 蓝牙5.3 /
Hi-Res 认证 (headphones); variant: watch with 心率监测 / 7天续航 /
50m 防水 / NFC 支付.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the listing library's registered cutouts (headphones /
  watch) + the callout poster reference
- **Deliverable 交付物:** `<stem>.jpg`, exactly 800×800; a VARIANT run
  (watch + different copy) proves the template

## Acceptance 验收 — `accept/callouts.mjs` (declared-spec verification)

`callout-spec.json` declares the field, stage, product, and each chip
{box, fill, title, anchor}:

| # | clause | value |
|---|---|---|
| 1 | format + canvas | JPEG, exactly 800×800 |
| 2 | field gradient | top/bottom band means == declared (≤ 8) |
| 3 | product stage + presence | stage white mean (≤ 8); product presence ≥ 10% of the stage box |
| 4 | product fidelity | image box mean == source composited over stage fill (≤ 10) |
| 5 | chips | each chip: fill-color share ≥ 35% of its box; white title ink ≥ 5% |
| 6 | leader lines | each declared segment shows the line ink at ≥ half of its sampled midpoints (±2px) |
| 7 | anchor dots | each anchor dot: ink presence ≥ 30% of its 14px box |
| 8 | copy distinctness | the variant declares different titles (spec-level) |
| 9 | margins | visible content ≥ 6px inside every edge |

Human clauses (the [quality bar](../README.md)): the chips don't cover
the product's face area; leader lines land ON features (not floating);
the composition reads as a real 卖点标注 hero (the owner gate).

## Runs 执行

`runs/` — dated dirs, deliverable + verdict each, the ladder in
`RECORDS.md`.
