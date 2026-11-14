# T03 — 相册跨页 (album spread)

The direction's LAST card: a wedding album SPREAD — two facing pages as
one wide canvas (3000×1500), composed from the T02-toned set. Left page
full-bleed groom portrait (face kept upper-left), right page the beach
couple, a declared white gutter strip down the center (the physical
seam), a caption bottom-right. The craft: a spread reads as ONE album
page pair — the tone register (T02) carries across, the gutter reads as
the physical binding, the caption closes the page.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the T02 deliverables (`T02-tone-set/runs/2026-11-14/groom|beach/deliverable.jpg`)
- **Deliverable 交付物:** `deliverable.jpg` — 3000×1500 spread + `spread-spec.json`

## Design 设计 (declared)

Left page (0..1500): groom cover-crop (scale 0.9375, rows y0 200 — the
face upper-center). Right page (1500..3000): beach cover-crop (scale
1.4045, cols x0 373 — the couple in frame). Gutter: white strip
(1495, 0, 10, 1500). Caption 「我们的婚礼 · 2026」 size 44 dark [70,70,75]
bottom-right (2200, 1400).

## Acceptance 验收 — `accept/spread.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 3000×1500 |
| 2 | left fingerprint | a face window matches the groom deliverable's mapped crop Δ≤18 |
| 3 | right fingerprint | a couple window matches the beach deliverable's mapped crop Δ≤18 |
| 4 | gutter | the center strip reads white (luma ≥230) ≥90% |
| 5 | caption ink | dark glyphs ≥5% in the caption window |
| 6 | tone continuity | the two pages' warmth delta ≤0.06 (the T02 register survives the layout) |
| 7 | safe zone | caption ≥60px margins (geometry) |

Human clauses: the spread reads as ONE album page pair (register
continuous across the gutter, no page outshining the other); the gutter
reads as the physical binding; nothing important cut by the crops.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
