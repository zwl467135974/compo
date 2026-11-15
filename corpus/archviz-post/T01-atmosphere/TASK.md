# T01 — 氛围光影 (atmosphere + volumetric light)

Task card #1 of [archviz-post](../README.md) — the midday shot graded
into the dusk atmosphere: a warm-cool camera-raw register + the
volumetric light from the sky + a subtle mist. The atmosphere thesis:
the bands measure PRESENCE (a shaft that isn't there fails; the
facade's texture retention guards against "atmosphere as blur").

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-villa-day.jpg` (1600×1064)
- **Deliverable 交付物:** `deliverable.jpg` — 1600×1064 + `atmo-spec.json`

## Design 设计 (declared)

camera-raw: temp +12 (the dusk warm), exposure −0.15, contrast +6,
highlights −8, shadows +10; lens-effects volumetric (threshold 62,
decay 0.93, toward the sky's brightest source); mist (amount 22).
Measured bands: the sky's warm shift (R−B ≥ +15 vs raw), the volumetric
shaft's window ≥ raw +10 local contrast, the facade's texture windows
≥ 0.85× the raw's.

## Acceptance 验收 — `accept/atmo.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1600×1064 |
| 2 | warmth | the sky window R−B ≥ raw's +15 (the dusk shift measured) |
| 3 | volumetric shaft | the declared shaft window's mean ≥ raw mapped +10 (the light present) |
| 4 | facade texture ×2 | the facade windows' energy ≥ 0.85× the raw's (atmosphere ≠ blur) |
| 5 | mist | the mist window's local contrast ≤ raw ×0.92 (the air between) |
| 6 | register | the deliverable's mean luma ∈ [raw−25, raw] (the dusk darkening, not crushed) |

Human clauses: the shot reads as GOLDEN HOUR (the dusk warmth, the
light from the sky, the mist in the air); the architecture reads crisp
— image by image.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
