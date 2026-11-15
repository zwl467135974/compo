# portrait-highend — 人像精修高端线 direction (deep-study + task inventory)

Direction #15 of the corpus campaign — the fashion/editorial
high-end retouch shape (map priority 36: scale 3 × freq 4 × cov 3).
The craft: high-end skin work — frequency separation (color/tone vs
detail/texture), dodge & burn light sculpting, grade to reference.
Sibling of wedding-studio (volume skin soften) but the STANDARD is
different: texture preservation is the acceptance axis, not speed.

[English](README.md) | 中文同文（双语合一）。

## Spec digest 规范摘要 (2026-11-16 first cut)

- **The frequency-separation contract**: the engine's
  `frequencySeparate { id, radius }` splits a layer into 低频
  (color/tone, box-blurred) + 高频 (detail/texture, linear-light,
  `high = (orig−low)/2+128` — the same convention as PhotoshopCAFE's
  8-bit Apply Image chart in materials/reference/). The craft: retouch
  ONLY the low (even the tonal patches), keep the high untouched
  (texture survives) — the texture-preservation is MEASURED, not
  assumed.
- **The numeric texture clause**: per skin window, the delivered/raw
  gradient-energy ratio (mean |luma(x)−luma(x+1)|) must stay in
  [0.85, 1.05] — texture survives; below = plastic skin (the defect
  class the owner's bar names), above = artifact injection.
- **The even-out clause**: per skin window, the 32px block-mean
  spread (max−min) must drop to ≤ 0.75× the raw's — the tonal patches
  evened WITHOUT flattening texture.
- **The locality clause**: outside the declared skin windows the
  deliverable ≈ the raw (|Δluma| mean ≤3) — the retouch is surgical.
- **Dodge & burn** (T02): paint light/shadow on overlay/soft-light
  layers, declared light/shadow windows measured against the raw.
- **Grade to reference** (T03): the deliverable's measured palette
  lands in the REFERENCE image's measured bands ±tol — the register
  is the target, not a declared band.

## Task inventory 任务清单 (serial)

| # | task 任务 | craft 工艺 | engine surface |
|---|---|---|---|
| T01 | 质感分离匀肤 | frequency separation: even the low, preserve the high | frequencySeparate, masked blur, masks |
| T02 | 双光源重塑 | dodge & burn light sculpting | paint/soft-light layers, masked strokes |
| T03 | 对标调色 | grade to reference | camera-raw, measured reference bands |

## Materials plan 素材计划

- Raw portraits: pexels (beauty close-ups with visible texture) —
  registered per the standing pattern.
- Craft references: PhotoshopCAFE's frequency-separation tutorial
  (reachable; recipe chart + layer stack, reference-only). Retouch
  RESULT references: real before/after images from reachable tutorial
  domains only (watermarked previews and AI renders skipped).

## Quality bar 质量标准

[corpus/README.md](../README.md) — the owner's 7-clause bar. The
detail-preservation ladder applies literally here: a fix that removes
skin texture is a DEFECT (the texture clause fails the run).
