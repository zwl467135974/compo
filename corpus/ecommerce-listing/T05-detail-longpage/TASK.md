# T05 — detail long-page 详情页长图

Task card #5 of [ecommerce-listing](../README.md) — serial after T04
([PROGRESS.md](../PROGRESS.md)). Status: **closed 2026-10-31 — 5/5 PASS.**

详情页长图: width-790 vertical scroll page assembled from modules — hero,
spec band, detail copy, info strip. The task proves MODULE COMPOSITION:
bands, repeated subject instances, paragraph text, and a declared design
spec the instrument verifies against.

## Task 任务

- **Input 输入:** the T02 transparent cutout + per-material copy (config in
  the generator)
- **Deliverable 交付物:** `<material-stem>.jpg`, 790×2000, four modules:
  hero (0–790, product + headline), spec band (790–1210, dark, 3 spec
  rows), detail copy (1210–1730, light, close-up subject + paragraph),
  info strip (1730–2000, dark, 3 guarantees)
- **Template 模板:** `tools/longpage-ops.mjs` — also emits
  `longpage-spec.json` (the DECLARED design: module bands with colors,
  text regions) — the instrument verifies render against the declaration

## Acceptance 验收 — `../accept/longpage.mjs`

| # | clause | value |
|---|---|---|
| 1 | format + canvas | JPEG, 790 × exactly the spec's height |
| 2 | module bands | sampled band color == declared (each module's bg), ≤ 6/channel |
| 3 | side margins | visible content ≥ 8px inside left/right |
| 4 | text ink | every declared text region: luminance spread p95−p5 ≥ 60 |
| 5 | hero product | subject alpha ≥ 25% of the hero module |
| 6 | no clipping | all declared content inside the canvas |

## Ladder results (2026-10-31) 战报

| material | verdict |
|---|---|
| headphones-yellow-bg | PASS |
| perfume-pink-bg | PASS |
| sneaker-red-bg | PASS |
| sneaker-soft-bg | PASS |
| display-multi-object | PASS |

watch/urban: carried skips (F3/F5/F7). Human clauses: visual review of the
long pages happens at the direction's human-confirmation gate (per the
owner's rule, instrument passes are provisional).

## Attribution 归因

No defects — the module-composition shape held on first contact; the
sidecar-spec pattern (generator declares, instrument verifies) is the
task's crystallized contribution.

## Outcome 结果

**T05 CLOSED — 5/5 PASS.**
