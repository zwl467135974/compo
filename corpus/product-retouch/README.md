# product-retouch — 产品精修 direction (deep-study + task inventory)

Direction #8 of the corpus campaign — the 60 tier's first card (priority
60, scale 4 × freq 5). The map's verdict: "path-perfect cutouts are a
strength; light reconstruction to prove." The craft: 精修 = perfection
AT ZOOM — edge-halo-free composites, white purity, synthesized light.

[English](README.md) | 中文同文（双语合一）。

## Spec digest 规范摘要 (2026-11-14 first cut)

- 精修 deliverables: 白底图 (pure-white listing images), detail crops
  (质感特写), light/shadow reconstruction (synthesized drop shadows,
  reflections), color accuracy.
- The zoom standard: judged at 200–400% — a composite that reads clean
  at fit-to-screen can carry halos, gray bands, or eaten edges that only
  zoom shows. The instruments measure AT the edge.
- The classic hard case: near-white-on-white (a white product on a
  light-gray studio bg) — the separation lives in a narrow luma band,
  and the naive white-point pull eats the product or hard-cuts the bg.

## Task inventory 任务清单 (serial)

| # | task 任务 | craft 工艺 | engine surface |
|---|---|---|---|
| T01 | 白底图 | whiten the studio-gray bg to pure white WITHOUT eating the white sole or the soft shadow | curves white-point, luminosity-band measures, edge-halo rings |
| T02 | 暗底抠图 | the watch off the dark wood: fine metallic edges, halo-free | setMask subject/keyColor, edge rings at zoom |
| T03 | 光影重建 | synthesized drop shadow / reflection on white | shadow synthesis, gradient measures |

## Quality bar 质量标准

[corpus/README.md](../README.md) — the owner's 7-clause bar. The zoom
standard: instruments sample AT edges and corners, not at
fit-to-screen averages.
