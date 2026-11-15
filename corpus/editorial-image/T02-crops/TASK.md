# T02 — 版式裁剪 (layout-ratio crops)

Task card #2 of [editorial-image](../README.md) — the photos cropped by
the layout ratios: the skyline → 16:9 (native band) + 1:1 (the towers
square); the crew → 16:9 + 4:5 (the rig portrait). Each crop DECLARES
which region is kept (the fingerprint window pins the placement and the
content — a wrong crop fails the window).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** the T01 normalized deliverables (`T01-normalize/runs/.../deliverable.jpg` ×2)
- **Deliverable 交付物:** `crops/{skyline-169,skyline-11,crew-169,crew-45}/deliverable.jpg`
  ×4 + per-crop spec + a parsed batch verdict

## Acceptance 验收 — `accept/crops.mjs <crops-root>`

Per crop: dims exact; the declared fingerprint window vs the normalized
source mapped, mean Δ≤10 (the placement + the content pinned by
pixels). BATCH parsed.

Human clauses: each crop keeps the photo's SUBJECT (the skyline's
towers, the crew's rig) — nothing important cut; the ratios read as
layout crops, not random trims.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
