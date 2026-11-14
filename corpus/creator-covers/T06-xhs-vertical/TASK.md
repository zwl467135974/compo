# T06 — 小红书竖版 (Xiaohongshu vertical cover)

The direction's LAST card. The 小红书 archetype differs from the B站
family: BRIGHT field, dark-on-light type (the inverted instrument —
every earlier card was white-on-dark), a 荧光笔 (highlight-marker)
strip behind the key phrase, and checklist chips (the 分享感 device).
1080×1440 (3:4).

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-portrait-woman.jpg` (cover-crop:
  scale 0.5625 width-bound, rows y0 100 — face upper-center), the
  subject's white wall IS the bright field
- **Deliverable 交付物:** `deliverable.jpg` — 1080×1440 + `xhs-spec.json`

## Design 设计 (declared)

Full-bleed cover-crop; title 不上班的第100天 size 100 DARK [35,35,40]
top-left; an amber 荧光笔 strip (585, 105, 320, 110, [255,214,90])
behind the 100天 phrase; subtitle 自由职业生存实录 size 48 gray
[90,90,98]; three white checklist chips (320×72, rounded) stacked
lower-left — 接单渠道 / 报价表 / 避坑清单 — each with a dark label.

## Acceptance 验收 — `accept/xhs.mjs <project-dir>`

| # | clause | value |
|---|---|---|
| 1 | dims | 1080×1440 |
| 2 | fingerprint | the face-zone window ≈ the raw's mapped window (0.9..1.1 — no adjustment) |
| 3 | title ink | DARK glyphs (luma ≤90) ≥8% in the title window — the inverted polarity |
| 4 | highlight | amber share ≥40% inside the strip box (glyph holes allowed) |
| 5 | subtitle ink | mid-gray (luma ≤130) ≥4% |
| 6 | chips ×3 | white share ≥50% + dark label ink ≥5% in each chip box |
| 7 | safe zone | declared boxes ≥60px inside (geometry) |

Human clauses: the bright-field register reads 小红书 (vs the B站 dark
family); the 荧光笔 reads as a marker swipe, not a box; the chips read
as a checklist — against the archetype family, image by image.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
