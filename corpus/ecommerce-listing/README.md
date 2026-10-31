# E-commerce product listing 电商商品图 — direction doc

[English](README.md) | [中文](README.zh-CN.md)

Task-corpus pilot #1 (batch pixel-ops shape). Status: **materials phase
landed 2026-10-31**; task cards next; execution last — per the campaign
order 研究岗位 → 分析任务 → 找素材 → 设计任务卡 → 训练执行.

## Task inventory 任务清单

| # | 任务 Task | 输入 Input | 交付 Deliverable | 验收基础 Acceptance basis |
|---|---|---|---|---|
| 1 | 抠图换白底 cutout→white | raw product photo (T1–T3) | 800×800 JPG, 纯白底 | 全指标可测 measurable |
| 2 | 透明底图 transparent variant | same | 800×800 PNG, alpha | 可测 |
| 3 | 投影/倒影合成 shadow & reflection | cutout result | 白底图 + 落地阴影 | 半指标(形状规格可测,自然度待定) |
| 4 | 主图 2–4 卖点图 benefit frames | cutout + 文案 | 场景/卖点图 ×3 | 规格 + 版式可测,审美待定 |
| 5 | 详情页长图 detail long-page | 模块素材 | 宽 790px 长图 | 尺寸/切分可测 |
| 6 | 批量规格化 batch normalize | N×raw | N×800×800 | 全指标可测 |
| 7 | 推广图变体 ad variants | cutout | 多版小图 | 规格 + 变体一致性可测 |

这个方向的特殊优势:**验收大多可度量**(角点纯白、主体占比、画布
尺寸、JPG 合规),是三个试点里指标型比例最高的——首个试点选它的
图谱判断成立。

**Task cards 任务卡:** [T01-cutout-white](T01-cutout-white/TASK.md) — card +
instrument (`accept/white-bg.mjs`, calibrated) landed 2026-10-31; **T1 ladder
executed same day**: 3/4 PASS (headphones / perfume / sneaker), 1 attributed
FAIL (watch — band ≡ bg color, re-tiered HARD). The loop produced: 1 skill
tool crystallized (`tools/mask-clean-render.mjs` render-feedback hole
cleanup + `tools/color-key-mask.mjs` uniform-bg alternative + driver
`tools/run-material.sh`), 2 instrument clauses (bg-clue #8; bg floor
248→245), 4 software/agent-surface gap candidates — **2 fixed same day** by
the attribution loop: RGB-JPEG export landed (`render -o out.jpg`, alpha
over white, quality flag; test/jpg-export.test.ts) and native-size mask
painting (strokePath target:mask maps through the linked layer transform,
sub-0.1% rounding-tolerant; malformed points now refused loudly instead of
NaN-silently). Remaining gaps: magic-wand op, birefnet_lite tier.
首个完整战役闭环已跑通,闭环产出的缺陷在同日修复。

## Platform spec digest 平台规范摘要(2026-10 查证)

**淘宝/天猫主图**:
- 标准尺寸 800×800(1:1),清晰可用 1000×1000;手机端推荐 750×750
- 主图 5 张常规 + 第 6 张白底图(不计入展示位)
- 天猫要求白底图 + 透明底图至少各一张
- **白底图**(官方 taobao.com/markets/sheying/baiditu + 共识):
  - 纯白背景 RGB(255,255,255),无阴影、无杂色
  - 主体清晰完整,**上下贴边或左右贴边,撑满画布不留白边**,占比
    ≥70%(部分类目要求更高)
  - 无水印、无文字、无 logo;商品正面展现;服装类不得出现模特/衣架
  - JPG 格式
- 场景图:氛围元素 ≤4 种,无过度修饰

**亚马逊白底图**(同任务的海外变体):纯白 RGB 255、800×800、JPG、
38KB–300KB、主体占 85%+。

规范 URL:tbk 淘宝百科主图尺寸系列 / taobao.com 白底图规范页 /
亚马逊商品图片指南页——任务卡落地时逐条固化具体数值。

## Materials status 素材现状

- `materials/raw/` — 7 张已验素材(T1×4 / T2×1 / T3×2),引擎实测
  尺寸/四角/均色,sha256 与授权见 [materials/raw/MATERIALS.md](materials/raw/MATERIALS.md)
- `materials/reference/` — 待建:交付参照将优先**程序化自制**(用
  compo 自己做基准交付物),真实 listing 截图仅作 reference-only 参照

## Still to research 待续调研

- 教程素材包挖掘:站酷/优设/B 站教程(网盘素材包)——任务步骤的
  真实记录,Phase 1 任务卡设计时逐个核对授权
- 品牌真实工作流样本(如能找到愿意共创的从业者最好)
- 阴影/卖点图的"自然度"验收代理指标——试点 2(婚纱修图)一并解

## Priority context 图谱定位

occupation-map 第 1 名(scale 5 × freq 5 × cov 4 = 100)。
RAW/批量方向与本方向共用机器,并入此试点。
