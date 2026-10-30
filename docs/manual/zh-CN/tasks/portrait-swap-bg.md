---
id: portrait-swap-bg
kind: task
status: done
family: selection-mask
tool: compo_cut_subject
ui: 选择 › 选择主体 → 选区 → 图层蒙版 → 置入背景 → 拖到最底
verify: compo probe <dir> --subject --region 0,0,160,160
ps: 选择并遮住 + 换背景
---
# 人像换背景，保留发丝

目标：把人物从原背景里分出来，放到新背景上，发丝不出硬边、不留原背景残影。

## 什么时候用

电商人像、证件照换底、合成前提取人物。**不适合**主体与背景同色、或主体大面积半透明的情况——那两类要先手动圈范围。

## 桌面版步骤

1. 打开图片，选中人物图层，**选择 › 选择主体**，等选区出现。
2. **选择 › 选区 → 图层蒙版**，背景变透明。
3. 点蒙版缩略图，用**硬度 0 的画笔**在白/黑之间补发丝：白色补回、黑色去掉。
4. **文件 › 置入** 新背景，图层面板把它拖到人物**下面**。
5. 看发丝：如果还有原背景的浅色边，说明蒙版没盖全，回第 3 步，别重新抠。

## agent 版

```bash
compo cut-subject portrait --layer hero
compo apply portrait - <<'JSON'
[
  { "op": "cleanMatte", "id": "hero", "radius": 2 },
  { "op": "addLayer",
    "layer": { "id": "bg", "kind": "image", "name": "背景" },
    "imageSource": "/abs/path/bg.jpg" },
  { "op": "reorderLayer", "id": "bg", "above": null }
]
JSON
```

- `cleanMatte` 去掉边缘残留的原背景色（发丝间的浅色边）
- `addLayer.imageSource` 把背景复制进工程，不引用外部路径
- `reorderLayer ... above: null` 把背景压到最底

## 验证

```bash
compo probe portrait --subject --region 0,0,160,160
```

| 指标 | 期望 | 不满足说明 |
|---|---|---|
| `subject.coverage` | 0.1–0.9 | 0 抠空 / 1 没抠动 |
| 左上角区域 `coverage` | 接近 0 | 原背景还在 |
| 左上角区域 `mean` | 接近新背景色 ±6 | 背景层位置或颜色不对 |
| `subject.touchesEdge` | false | 人物贴边，先扩画布 |

## 和 PS 的差别

PS 走「选择并遮住」的独立工作区，能实时看边缘；我们是「选区 → 蒙版 → 在画布上直接画」，没有独立工作区。
代价：看不到实时边缘预览；好处：蒙版始终是普通图层属性，随时能改，不会烧进像素。

## 常见失败

- **发丝变成一撮灰**：`cleanMatte` 的 `radius` 给大了，降到 1–2
- **人物边缘有一圈原背景的绿/蓝**：抠图前原背景是纯色，蒙版边缘混了色；加一步 `cleanMatte` 或在蒙版上收 1px
- **背景盖住了人**：`reorderLayer` 没生效，检查 `above: null` 是否被后续 `addLayer` 覆盖
