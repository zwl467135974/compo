# wedding-studio — 婚纱影楼 direction (deep-study + task inventory)

Direction #7 of the corpus campaign — the occupation map's
**craft-judgment stress test** (priority 75, scale 5 × freq 5; the
Phase-1 pilot that "forces the acceptance-instrument problem to be
solved for real"). The work: batch skin softening, tone unification,
album spreads — where the deliverable's quality is a JUDGMENT, and the
instrument must encode that judgment or the corpus is fake.

[English](README.md) | 中文同文（双语合一）。

## Spec digest 规范摘要 (2026-11-14 first cut, grows per task)

- 影楼 retouch pipeline: cull → skin soften (磨皮: PS Frequency
  Separation — smooth the low, keep the high) → dodge&burn / tone
  unification (统一全组影调) → album spread layout (跨页).
- The craft judgment, made measurable (the instrument thesis of this
  direction): softening is judged on the SMOOTH-vs-PLASTIC axis — skin
  high-frequency energy DOWN but not gone, texture (beard/hair/brows)
  UP-holding, tone untouched, nothing changed outside the mask.
  Each axis becomes a declared measured band; the owner gate judges
  what the bands cannot.
- Engine surface: `frequencySeparate` (the LOW/HIGH split, Linear
  Light) + masked adjustment layers (the retouch flow: smooth the low
  UNDER the mask, the high re-adds texture) + `camera-raw` for tone.

## Task inventory 任务清单 (serial)

| # | task 任务 | craft 工艺 | engine surface |
|---|---|---|---|
| T01 | 磨皮配方 | declared skin-soften recipe: smooth the low under a skin mask, texture survives on the high | frequencySeparate, masked gaussian adjustment, variance instruments |
| T02 | 全组影调统一 | the couple set to one declared tone grade | camera-raw + lerp baselines |
| T03 | 相册跨页 | a spread layout from the set | composition + typography |

## Quality bar 质量标准

[corpus/README.md](../README.md) — the owner's 7-clause bar. The
aesthetic-instrument thesis: every judgment axis declares a measured
band WITH its mechanism; disabling a band is a false closure.
