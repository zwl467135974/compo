# `.compo` 项目格式 — 版本 1

[English](format.md) | 中文

一个 `.compo` 项目是一个**目录**：

```
scene.compo/
  manifest.json          ← 整个文档（图层、顺序、设置）
  images/
    <layerId>.png        ← 图层像素（直通 RGBA8）
    <layerId>.mask.png   ← 可选的光栅蒙版（灰度）
```

除像素外的一切都住在 manifest 里。Agent 编辑 manifest；像素以 PNG 文件形式
到达（生成、导入或从其他工具导出）。

## manifest.json

```jsonc
{
  "format": "compo-project",
  "version": 1,
  "canvas": { "width": 512, "height": 512 },
  "layers": [ /* 自底向上 */ ]
}
```

### 图层记录

```jsonc
{
  "id": "sun",                       // 唯一且稳定 — agent 按引用图层
  "name": "Sun glow",                // 可选，面向人类
  "kind": "image",                   // "image" | "adjustment"

  // 图像图层：
  "imageFile": "images/sun.png",     // 相对项目根目录，正斜杠
  "transform": {                     // 可选；任何字段都可省略
    "x": 176, "y": 96,               // 图层矩形左上角，旋转前（缺省 0, 0）
    "width": 160, "height": 160,     // 摆放尺寸（缺省 = 源图自然尺寸）
    "rotation": 0,                   // 绕矩形中心顺时针角度
    "flipX": false, "flipY": false
  },

  // 调整图层（无 imageFile）：
  "adjustment": { "type": "exposure", "exposure": -1.4 },

  "visible": true,                   // 缺省 true
  "opacity": 1,                      // 0..1；调整图层上 = 调整强度
  "blendMode": "screen",             // 见下；调整图层上必须是 "normal"
  "mask": {                          // 可选，两种图层都可用
    "file": "images/sun.mask.png",
    "enabled": true,
    "linked": true                   // v1：蒙版始终跟随图层变换
  }
}
```

### 语义

**顺序。** `layers[0]` 在最底层。调整图层重映射文档中合成于其*下方*的全部
内容。

**变换是非破坏性的。** 源 PNG 永不被修改；变换只把它们摆进文档空间。今天
放大、明天缩回——完整分辨率始终保留。

**蒙版。** 灰度；**白 = 显现，黑 = 遮挡**（luma → alpha）。图像图层的蒙版是
*链接*的：精确跟随图层变换。调整图层的蒙版拉伸至整个画布——蒙版与画布尺寸
不一致，是 agent 不该被迫去 debug 的静默 bug。

**混合模式。** `normal · multiply · screen · overlay · darken · lighten ·
difference · color-dodge · color-burn` — 标准可分离数学，与 SVG/canvas 合成
规范结果一致。

**调整。**

| 类型 | 字段 | 范围 |
|------|------|------|
| `exposure` | `exposure`（档） | −10..10 |
| `levels` | `inBlack`, `inWhite`, `gamma`, `outBlack`, `outWhite` | 0..254 / 1..255 / 0.01..10 / 0..255 / 0..255 |
| `curves` | `points: [{x,y}]` | 2..32 个点，x/y 0..255，按 x 分段线性 |
| `hue-saturation` | `hue`, `saturation`, `lightness` | ±180° / ±100 / ±100（HSL） |
| `invert` | — | — |

调整只重映射颜色——**alpha 永不被触碰**。`opacity < 1` 时结果与源按强度混合：
`out = src + (adjusted − src) · strength`。

**色彩空间。** 全程 sRGB，直通（非预乘）RGBA8。

### 限制

| 限制 | 值 |
|------|---|
| 画布边长 | 30,000 px |
| 图层数 | 10,000 |
| manifest 大小 | 4 MiB |
| 曲线点数 | 32 |

## 安全模型

- **先验证，再做任何事。** 加载器拒绝非法结构、越界值、缺失资产、绝对路径和
  `..` 穿越——并且把*所有*问题一次列全，而不是只报第一个。
- **原子写入。** 变更一律走 ops（`compo apply` / MCP `compo_apply`）：ops 先
  作用于内存副本，结果完整重验证，然后 `manifest.json` 经 tmp + rename 替换。
  失败的批次绝不写 `manifest.json`（验证失败前已拷入或已合成的像素文件可能
  遗留为未引用状态——没有图层指向它们之前不具任何意义）。
- **路径监狱。** 所有文件引用都是项目相对路径、相对项目根解析；任何东西都
  逃不出去。

## Op 一览

`compo apply` / MCP `compo_apply` 接受一个有序的 ops JSON 数组：

| op | 作用 |
|----|------|
| `addLayer { layer, imageSource? \| imageFile?, above? }` | 插入图层；`imageSource` 导入外部文件为 `images/<id>.<ext>`，`imageFile` 引用项目内已有像素 |
| `updateLayer { id, patch }` | 修补图层属性（永不改 `imageFile`——像素经导入/替换类 op 变更） |
| `removeLayer { id }` · `reorderLayer { id, above? }` | 删除 · 移动（`above: null` = 置底） |
| `setMask { id, file? \| source? \| fill?, enabled? }` | 挂载光栅蒙版 |
| `clearMask { id }` | 摘掉蒙版 |
| `importImage { as, source? \| fill? }` | 一次备好像素存于 `images/<as>.<ext>`，供多图层共享；重复导入即覆盖 |
| `replaceImage { id, source? \| fill? }` | 原位换某图层的像素——id、变换、蒙版、混合设置全保留；文件被覆盖，所有共享它的图层一并更新 |

`fill` 程序化合成 PNG——一个 `background` 十六进制底色加若干
`rect`/`ellipse` 形状（十六进制颜色）——蒙版与纯色色罩从此不需要外部脚本。
在蒙版上，luma 即显现强度：`#ffffff` 全量，`#808080` 减半。

## 版本策略

新增可选字段保持版本 1。语义变更则提升 `version`；读取器对新版本大声报错，
而不是错误渲染。
