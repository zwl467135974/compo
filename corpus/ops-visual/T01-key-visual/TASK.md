# T01 — 主视觉 KV (campaign key visual)

Task card #1 of [ops-visual](../README.md) — the campaign key visual:
the hero photo, the scrim, the title/subtitle, the dates badge, the
brand mark — a portrait poster 1080×1440 (the 3:4 渠道母版). The
craft: a KV reads as a CAMPAIGN (one look, one voice: title hierarchy,
the phase badge, the brand line) — every element declared, the
register measured.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-kv-coffee.jpg` (1600×1068)
- **Deliverable 交付物:** `deliverable.jpg` — 1080×1440 KV + `kv-spec.json`

## Design 设计 (declared)

Hero cover-crop (the latte cup centered-low, scale 0.675) + a bottom
scrim; title 「慢煮时光」 size 130 white bold centered; subtitle
「春季手冲特调 · 第二家门店开业」 size 52 [228,232,238]; dates badge
「3.15 — 4.15」 white text on a deep-green rounded chip (720, 1005,
260, 76, [42,110,86]); brand mark 「山雾咖啡 BRAND」 size 36 [200,205,
212] bottom-center.

## Acceptance 验收 — `accept/kv.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1080×1440 |
| 2 | hero fingerprint | a latte-art window vs the raw's mapped crop, mean Δ≤10 |
| 3 | scrim + title legibility | the title window: white ink ≥6% AND the local bg strip ≤ field+25 (the scrim darkens under the title) |
| 4 | subtitle ink | ≥4% |
| 5 | dates badge | green share ≥40% + white label ink ≥5% |
| 6 | brand mark ink | ≥3% |
| 7 | safe zone | the title/badge/brand boxes ≥60px margins (geometry) |

Human clauses: the KV reads as a CAMPAIGN poster (title hierarchy, the
badge dates, the brand line) — not a photo with text on it; the hero's
warmth survives the scrim. Image by image.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
