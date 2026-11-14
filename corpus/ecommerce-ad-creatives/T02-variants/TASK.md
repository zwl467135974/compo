# T02 — A/B 变体 batch

Task card #2 of [ecommerce-ad-creatives](../README.md). Status:
**card + tooling landed 2026-11-14 (autonomous round).**

The direction's speed claim, made executable: the T01 layout generator
takes `--config <json>` (slots: product/price/ribbon/badge/gift; colors:
frame/field/badge) and the batch driver renders EVERY config through the
same pipeline, verifies each with the T01 instrument (badge hue band
DERIVED from the declared fill — themed badges are violet/blue/gold),
then gates PAIRWISE DISTINCTNESS at the conversion slots (ribbon + wedge
+ badge window means must differ ≥15/channel between every pair —
identical ads shipped as "variants" is the failure this card exists to
catch).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `configs/*.json` — four themed variants (618-violet
  headphones ¥369.9 / nianhuo-crimson perfume ¥459 / shuang11-blue watch
  ¥1299 / 618-gold sneaker ¥399), each declaring its slot copy + palette
- **Deliverable 交付物:** one 800×800 JPEG per config + the batch
  distinctness verdict

## Acceptance 验收

Each variant runs the full T01 clause set (`../T01-admain/accept/admain.mjs`,
badge band derived from the declared fill); then `accept/variants.mjs`
gates pairwise distinctness (≥15/channel at any conversion window, N≥4).
The image gate also caught a REAL config-flow defect on the first batch:
the gift label ignored `--config` (still reading the default 素材本/错题本
on v2/v3/v4) — the label now follows the config.

## Runs 执行

`runs/` — dated dirs, deliverable + verdict per variant, the ladder in
`RECORDS.md`.
