# T03 — 裁剪/水印导出 (crop + watermark export)

Task card #3 of [photographer-raw-batch](../README.md) — the direction's
last card. Status: **card + tooling landed 2026-11-14 (autonomous round).**

The export step: each T02-developed photo gets a DECLARED spec-crop (a
ratio: 4:5 / 1:1 / 16:9) and a DECLARED watermark stamp (© line,
bottom-right, shadowed for legibility on any background), rendered in one
pass. The crop is expressed the project-native way: the export canvas IS
the crop window, the developed photo placed at the declared negative
offset — placement pinned by interior fingerprint windows.

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the four T02-developed photos (archived deliverables)
- **Deliverable 交付物:** `exports/` — one JPEG per photo at its declared
  ratio, each watermarked + `batch-report.json`

## Acceptance 验收 — `accept/exports.mjs <exports-root>`

| # | clause | value |
|---|---|---|
| 1 | declared ratios | each export's dims == its declared crop rect size (±1px) |
| 2 | crop placement pinned | 3 interior windows per export == the developed source's same-relative windows (≤ 6/channel) — WHICH window was cropped is pinned by pixels |
| 3 | watermark | each watermark box: near-white glyph ink ≥ 3% + a dark shadow rim present (glyph edges < 120 lum) |
| 4 | no double-processing | the export's non-watermark px match the developed source's mapped px within JPEG tolerance (≤ 6) — crop only, no re-development |
| 5 | batch completeness | 4 exports, 4 distinct ratios covered (4:5 / 1:1 / 4:5 / 16:9) |

Human clauses (the [quality bar](../README.md)): the crops FRAME well
(the subject centered, nothing important cut); the watermark reads
professional (small, cornered, legible-but-not-loud) — the owner gate.

## Runs 执行

`runs/` — dated dirs (exports/ + verdicts), the ladder in `RECORDS.md`.
