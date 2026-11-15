# editorial-image — 图文编辑 direction (deep-study + task inventory)

Direction #13 of the corpus campaign — the 48 tier (priority 48, scale
3 × freq 4, cov 4). The craft: editorial/news-photo processing —
normalize a SET of photos to one wire register (exposure evened,
neutral WB, standard contrast), crops by layout ratio, credit/caption
lines.

[English](README.md) | 中文同文（双语合一）。

## Spec digest 规范摘要 (2026-11-15 first cut)

- The wire look: no stylization — the photos read as shot through ONE
  consistent register (the unification thesis: the cross-photo deltas
  small). The credit line: 「PHOTO · 摄影师/来源」 per photo.
- The engine surface: camera-raw per-photo recipes + engine text layers
  (the credit strips).

## Task inventory 任务清单 (serial)

| # | task 任务 | craft 工艺 | engine surface |
|---|---|---|---|
| T01 | 归一化批 + 署名条 | 2 photos → one wire register + credit strips, cross-photo deltas | camera-raw, text layers, batch |
| T02 | 版式裁剪 | the photos cropped by the layout ratios (16:9 / 1:1 / 4:5) | spec-crop geometry |
| T03 | 图文版式 | a photo + caption text plate (the 图文 layout) | text layers, layout |

## Quality bar 质量标准

[corpus/README.md](../README.md) — the owner's 7-clause bar. The wire
thesis: NO stylization — the register bands measure neutrality, and
the cross-photo deltas measure consistency.
