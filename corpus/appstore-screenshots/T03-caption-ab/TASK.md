# T03 — 文案 A/B 批 (caption A/B batch)

The direction's LAST card: ONE frame (the T01 composite at the required
1290×2796), FOUR caption systems in one pipeline invocation — the
localization/iteration multiplier the map names. The constant: the
frame (gradient + rounded card + appshot). The variable: caption +
subtitle + optional release badge.

- **A**: 记录每一段山路 / 离线地图 · 轨迹记录 · 一键分享 (the control)
- **B**: 山野在召唤 / 20000+ 条轨迹等你探索 (community pull)
- **C**: 拍下来，就出发 / 相机 · 识别 · 路线规划 (action-first)
- **D**: 山径 v3.0 全新上线 / 新增等高线与夜间模式 + green NEW·V3 badge
  (the release-note variant)

[English](TASK.md) | 中文同文（双语合一）。

## Task 任务

- **Input 输入:** `materials/raw/raw-appshot-lake.jpg` + the T01 frame
- **Deliverable 交付物:** `variants/{a,b,c,d}/deliverable.jpg` + per-
  variant spec + a parsed batch verdict

## Acceptance 验收 — `accept/ab2.mjs <variants-root>`

Per variant: dims; gradient ×3 (lerp baselines); caption ink ≥6% in the
per-variant window; subtitle ink ≥4%; badge (declared: green share
≥40% + white label ≥4%) or "absent (declared)"; card fingerprint Δ≤18 +
corner + shadow (the constant frame, the T02 clause code); safe zone ≥70
(geometry). BATCH verdict parsed.

Human clauses: four DISTINCT value props over one frame, each reading
store-grade — the A/B point.

## Runs 执行

`runs/` — dated dirs, RECORDS.md carries the ladder.
