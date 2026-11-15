# T01 — 三步教程版式 (3-step tutorial plate)

Task card #1 of [tech-docs](../README.md) — the step plate: THREE
panels (the product-retouch pipeline's stages: raw capture → cutout →
light rebuild) side by side, each with a numbered badge chip, a stage
name, and a caption band; the plate header above. The dogfooding
deliverable: the documentation plate rendered BY the engine being
documented.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the three registered stage images (`materials/raw/`)
- **Deliverable 交付物:** `deliverable.jpg` — 3000×1600 plate + `plate-spec.json`

## Design 设计 (declared)

Header band (y 0..170): plate title 「手表精修 · 三步流程」 size 76 dark
+ the subtitle line size 40 gray. Three panels (420×420 each, rounded
r16) at x 150/840/1530, y 330 — the stages cover-fitted. Numbered
badge chips (56×56 circles, [42,110,86] green, white numerals) at each
panel's top-left (+12,+12). Stage names size 46 centered under each
panel. Caption bands (size 30 gray, 2 lines each) under the names. The
plate bg [245,244,242].

## Acceptance 验收 — `accept/plate.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 3000×1600 |
| 2 | panels ×3 | each panel's interior vs its stage image cover-mapped, mean Δ≤10 |
| 3 | badges ×3 | green share ≥40% + white numeral ink ≥5% per badge window |
| 4 | stage names | dark ink ≥4% per name window |
| 5 | captions | gray ink ≥3% per caption window |
| 6 | header | the title ink ≥5% |
| 7 | safe zone | the panels/badges/text ≥60px margins (geometry) |

Human clauses: the plate reads as a TUTORIAL (left-to-right
progression, the numbers guiding the eye); the badges don't cover
critical content; the captions carry the steps.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
