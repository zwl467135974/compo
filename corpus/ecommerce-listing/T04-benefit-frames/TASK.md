# T04 — benefit frames 主图 2–4 卖点图

Task card #4 of [ecommerce-listing](../README.md) — serial after T03
([PROGRESS.md](../PROGRESS.md)). Status: **closed 2026-10-31 — 5/5 PASS.**

主图 2–4 are the selling frames: product on a brand-color background with
CJK benefit copy — the frames where the listing stops being a photo and
becomes an argument. This task also carries **F9 (CJK type depth)**: the
frame copy is Chinese, set in Microsoft YaHei through compo's live text
layers (format v4; the engine rasterizes the spec).

## Task 任务

- **Input 输入:** the T02 transparent cutout (committed per material) +
  per-material copy (headline + 2 specs) in the template config
- **Deliverable 交付物:** `<material-stem>.jpg`, 800×800, brand bg + product
  (scaled 0.66, centered, feet ≈ 698) + 3 live text layers:
  headline (y 44, size 66 bold, centered, boxW 720) and two spec blocks
  (y 726, size 42, left/right halves)
- **Template 模板:** `tools/frame-ops.mjs` — the layout is fixed so the
  instrument can verify slots; the copy is real listing language per
  material (e.g. 静界·主动降噪 / 40小时长续航 / Hi-Res 音质认证)

## Acceptance 验收 — `../accept/frame.mjs`

| # | clause | value |
|---|---|---|
| 1 | format + size | JPEG, exactly 800×800 |
| 2 | margins 边距 | visible content (lum < 235) ≥ 8px inside every edge |
| 3 | text ink 文字落墨 | every declared text region (from the manifest's text specs) has ink: luminance spread p95−p5 ≥ 60 |
| 4 | text contrast 对比度 | same measure — the spread IS the readability check (text vs its bg) |
| 5 | product presence 产品在场 | subject alpha ≥ 30% of the canvas |
| 6 | separation 图文分离 | subject coverage inside each text region ≤ 25% (copy never sits on the product's core) |

CJK/tofu (F9): the engine test-suite already renders YaHei CJK; the frame
adds the listing-context visual clause — one human glance per run recorded
in the ladder (all five clean, no tofu, no fallback boxes).

## Ladder results (2026-10-31) 战报

| material | verdict | copy |
|---|---|---|
| headphones-yellow-bg | PASS | 静界·主动降噪 / 40小时长续航 / Hi-Res 音质认证 |
| perfume-pink-bg | PASS | 黑金限量款 / 东方木质调 / 留香12小时 |
| sneaker-red-bg | PASS | 轻量缓震跑鞋 / 网面透气 / 回弹大底 |
| sneaker-soft-bg | PASS | 英伦麂皮 / 复古楦型 / 软底舒适 |
| display-multi-object | PASS | 出行三件套 / 一盒收纳 / 随行随用 |

watch/urban: carried skips (F3/F5/F7 — same matte blockers as T01-T03).

## Attribution 归因

No defects this task — the text layer, font resolution and CJK rasterization
held end-to-end on first contact with real listing copy. F9 answer: **CJK
type is NOT a gating factor** at current scope (point text + paragraph box +
faux bold cover the 卖点图 shapes; warp and vertical exist for the exotic
cases).

## Outcome 结果

**T04 CLOSED — 5/5 PASS.**
