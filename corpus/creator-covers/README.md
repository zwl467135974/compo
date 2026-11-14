# creator-covers — 自媒体封面 direction (deep-study + task inventory)

Direction #5 of the corpus campaign — the occupation map's remaining
**100-tier** row (Creator thumbnails/covers: subject cutout, bold text,
high-variant iteration at speed; scale 5 × freq 5 × cov 4). The map
flags it "the purest agent-shaped work", and its Phase-1 note names CJK
typography depth as the possible real gating factor — THIS direction is
pilot 3 of the three-shape set (volume pixel-ops ✅ listing → craft
judgment → **composition-speed** ⬜ this).

[English](README.md) | 中文同文（双语合一）。

## Spec digest 规范摘要 (2026-11-14 web research + the 4 real references)

| platform | spec | source |
|---|---|---|
| Bilibili 视频封面 | 1920×1080 (16:9); the APP home re-crops to ≈3:2 → keep face+title inside the central band; core elements ≥80px from edges | B站官方规定 + 避坑指南 |
| 公众号首图 | 900×383 (2.35:1); 次图 200×200 (1:1) | 7 年新媒体尺寸帖 |
| 朋友圈分享卡 | 5:6 (720×864) | 同上 |
| 视频号 | 横 16:9 / 竖 1080×1440 (3:4) | 微信封面帖 |
| 小红书 | 3:4 (1080×1440) vertical-dominant | 平台惯例 |

Cover craft conventions (read off the four REAL references):

- **人像大字型** (ref-talkshow): face-forward subject fills the frame;
  2-line bold CJK title (line 1 smaller, line 2 much bigger), title in
  near-white with a dark rim/stroke for separation; ONE highlight device
  (a solid banner strip behind the leading phrase, two-tone title).
- **全幅剧照型** (ref-game-walkthrough): full-bleed still, a giant
  translucent numeral as the episode anchor, calligraphy-flavored title,
  subject right / text left-third.
- **知识区型** (ref-knowledge-geo): full-bleed scene + scrim + title lockup.
- Title ink occupies ~15–25% of the cover; ≤2 typefaces; exactly one
  highlight device; the title must survive the 3:2 re-crop and the
  200px-thumbnail shrink (bold weights, high contrast).

## Engine surface the direction exercises 引擎面

`setMask subject` (the u2net ML matte — PS 选择主体) · text layers (the
ENGINE's own CJK rasterizer — earlier corpus rounds drew type as canvas
assets, which dodged exactly the surface the map warns about; this
direction rides `text:` specs + `effects` stroke/shadow on them) ·
shape layers (banners/bars) · adjustment layers for scrim/tone ·
batch/variants.

Known engine finding going in: the CLI text rasterizer ignores `runs`
(format.md's "readers without run support degrade to the spec-level
style") → mixed-style lines are composed as SEPARATE text layers per
styled segment. Record if it bites.

## Task inventory 任务清单 (serial)

| # | task 任务 | craft 工艺 | engine surface |
|---|---|---|---|
| T01 | 人像大字封面 | subject cutout + 2-line bold CJK title + highlight banner, 1920×1080 | setMask subject, text layers + effects, shape banner |
| T02 | 全幅剧照封面 | full-bleed + giant translucent numeral + title lockup | opacity/blend, text layers, tone |
| T03 | 知识区封面 | full-bleed scene + scrim + badge | adjustment scrim, gradient overlay |
| T04 | 多比例变体 | one design → 900×383 / 200×200 / 1080×1440 | per-ratio re-composition, batch |
| T05 | A/B 标题变体批 | same design, N title/tone variants in one pass | the speed-iteration shape |
| T06 | 小红书竖版 | 1080×1440 vertical composition | layout re-balance |

## Quality bar 质量标准

[corpus/README.md](../README.md) — the owner's 7-clause bar, serial
cards, dated runs, real thresholds, image-by-image inspection; the
references above are the acceptance anchors (owner gate compares the
deliverable against the archetype's professional bar).
