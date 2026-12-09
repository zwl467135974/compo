# `.compo` 项目格式

[English](format.md) | 中文

版本 1–7。v7 新增帧动画（GIF 时间轴）；v6 新增图案叠加的 `blend`；v2 新增图层组、剪贴蒙版与图层效果；v3 新增组蒙版；v4 新增活蒙版；
v5 新增深色深像素（16-bit PNG / EXR / Radiance .hdr 图层图像）；v12 新增
文档时间线（关键帧动画——无中生有线的时间维，见 docs/genesis.zh-CN.md）；v25 新增纯色图层；v26 新增光栅变换配方的 `input`；v27 让笔画记录带上它作画时的选区与锁定透明像素；v28 让引擎记录说明它画的是图层蒙版（`target: "mask"`）；v29 让笔画记录携带 zlib 压缩的选区；v30 让笔画记录带上它作画时的画布纹理——
全部为
可选字段。v1 文档仍然
可读，旧读取器对新版本大声拒绝。

一个 `.compo` 项目是一个**目录**：

```
scene.compo/
  manifest.json          ← 整个文档（图层、顺序、设置）
  images/
    <layerId>.png        ← 图层像素（直通 RGBA8——或 RGBA16：深层）
    <layerId>.exr        ← HDR 图层像素（线性光半浮点，v5）
    <layerId>.hdr        ← HDR 图层像素（Radiance RGBE，v5）
    <layerId>.mask.png   ← 可选的光栅蒙版（灰度，恒为 8-bit）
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

**画布标志。** 两个可选布尔量说明像素来自哪种文档模型（都由 PSD 导入器
写入，默认关闭）：`linear: true` 标记 32 位文档——样本是线性光且不裁剪，
调整就在线性域求值（stops/offset/gamma 直接作用在线性样本、levels 进度
不夹紧、channel-mixer 混墨量），之后再编码回显示域；`gray: true` 标记
灰度文档，样本活在灰度工作空间（Dot Gain 20%，约 1.73 幂而非 2.2）——
只有 Exposure 的线性化能看出这个差别。

### 图层记录

```jsonc
{
  "id": "sun",                       // 唯一且稳定 — agent 按引用图层
  "name": "Sun glow",                // 可选，面向人类
  "kind": "image",                   // "image" | "adjustment" | "solid"（v25）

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

  // 纯色图层（v25，无 imageFile）：铺在画布或 transform 矩形上的一块平色
  "solid": { "color": [255, 214, 0] },

  "recipe": { /* 可选，不限版本：这一层是怎么做出来的——见「纯色图层与色调分带」 */ },

  "visible": true,                   // 缺省 true
  "opacity": 1,                      // 0..1；调整图层上 = 调整强度
  "fillOpacity": 1,                  // 0..1；PS「填充」：只缩图层自身像素，
                                     // 不缩图层效果——纯色填充 0 就是纯粹的
                                     // 阴影/发光载体
  "blendMode": "screen",             // 见下；调整图层上必须是 "normal"
  "madeBy": "owner",                 // 可选："owner" | "agent" —— 谁做的这个图层（见「来源」）
  "touchedBy": ["agent"],            // 可选：还有谁写过它的像素或蒙版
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
*解链*（附加字段，v3）：`mask.maskLinked: false` 加
`mask.maskPlacement: {x, y, width, height}` 让蒙版保有自己的文档空间矩形——
不再跟随图层变换（即编辑器的蒙版解链；PSD 导入也用它承载位于自身矩形的
蒙版；`compo_apply` 的 `setMask` 接受同样的 `maskPlacement`）。

**混合模式（27 种，PS 全集）。** `normal · dissolve · darken · darker-color ·
multiply · color-burn · linear-burn · lighten · lighter-color · screen ·
color-dodge · linear-dodge · overlay · soft-light · hard-light · vivid-light ·
linear-light · pin-light · hard-mix · difference · exclusion · subtract ·
divide · hue · saturation · color · luminosity`——可分离项遵循 SVG/canvas
合成规范（最后四个是非可分离的 hue/sat/color/lum 算子）。`dissolve` 在文档
坐标哈希处把图层有效 alpha 抖动为 0/1（两引擎一致、平铺稳定）；
`darker-color`/`lighter-color` 按通道和比较挑选整色。

**混合颜色带（Blend If，加法字段，v1 agent-only）。** 图层字段
`blendIf: { this?: {black?, white?, feather?}, under?: {...}, channel? }`——
PS 混合颜色带：逐像素灰度门，乘进图层有效 alpha。`this` 门控图层自身
亮度（或 `channel`：red/green/blue），`under` 门控每像素处背景的亮度；
每个区间显现 [black, white]，`feather` 以亮度单位软化两边。带 blend-if
的图层逐像素合成（W3C 公式覆盖全部可分离模式——管线通路读不到背景）；
非可分离模式响亮拒绝；仅普通像素图层、无效果（先合并）。深色文档同样
门控（blendDeep）。

**调整。**

| 类型 | 字段 | 范围 |
|------|------|------|
| `exposure` | `exposure`（档） | −10..10 |
| `levels` | `inBlack`, `inWhite`, `gamma`, `outBlack`, `outWhite` | 0..254 / 1..255 / 0.01..10 / 0..255 / 0..255 |
| `curves` | `points: [{x,y}]`，`channels?: {red?, green?, blue?}`（各为点列表） | 2..32 个点，x/y 0..255；穿过控制点的自然三次样条（Photoshop 的曲线）；逐通道曲线先跑，合成曲线在其上 |
| `hue-saturation` | `hue`, `saturation`, `lightness`, `colorize?` | ±180° / ±100 / ±100（HSL）；`colorize` 时色相/饱和度为绝对值（PS 着色） |
| `threshold` | `level` | 1..255；PS 灰度亮度低于阈值→黑，≥阈值→白 |
| `posterize` | `levels` | 2..255 每通道色阶数 |
| `channel-mixer` | `monochrome?`,`red?`/`green?`/`blue?`/`gray?`（各为 `{red, green, blue, const}`） | 百分比权重 −200..200；缺省的行原样直通 |
| `photo-filter` | `color` [r,g,b], `density`, `preserveLuminosity?` | 0..100；单个线性光 D50 矩阵，`preserveLuminosity` 时按亮度归一 |
| `selective-color` | `relative`、`ranges: {reds, yellows, greens, cyans, blues, magentas, whites, neutrals, blacks}`（各为 `[c, m, y, k]` 百分比） | −100..100；`relative` 按已有墨量缩放改动，否则按剩余空间缩放 |
| `vibrance` | `vibrance`, `saturation?` | −100..100；低饱和像素提升最多；`saturation` 是 PS 同面板的饱和度滑块，先行生效 |
| `brightness-contrast` | `brightness`, `contrast`, `legacy?` | −255..255 / −100..100；`legacy` 用经典 259 斜率公式 |
| `invert` | — | — |
| `gradient-map` | `stops`（`pos` 0..1 升序，`color` [r,g,b]）、`reversed?` | 1..32 个色标 |
| `black-white` | `red`、`green`、`blue`（旧三带）或 `reds`、`yellows`、`greens`、`cyans`、`blues`、`magentas`（PS 六带，百分比），`tintColor?` [r,g,b] | 权重 0..2 / 0..300 %；着色按「颜色」混合模式混合（色调取 tint 的、明度取灰阶的） |
| `color-balance` | `shadow`, `mid`, `highlight`（各 [c-r, m-g, y-b]）、`preserveLuminosity?` | −100..100 |
| `gaussian-blur` | `radius` | 0.1..250 文档像素 |
| `motion-blur` | `angle`, `distance` | −90..90° / 1..2000 像素 |
| `progressive-blur` | `from`、`to`、`startX?`、`startY?`、`endX?`、`endY?`、`radial?`、`inverted?` | 渐变线起点/终点的模糊像素 0..250；线默认从画布 35% 高度到画底，编辑器里在画布上直接拖动；`radial` 从起点向外圈渐变到过终点的圆 |
| `field-blur` | `pins: [{x, y, blur}]`, `bokeh?` | 1..32 个锚点，blur 0..250 px；半径图 = 各锚点的反距离平方加权——单锚点即整图均匀模糊，如 PS 的模糊画廊 |
| `wave` | `generators?`, `wavelength: [min,max]`, `amplitude: [min,max]`, `shape?`, `undefinedAreas?`, `seed?` | generators 1..64（默认 4）；波长 px ≥ 1；振幅 px 0..999；shape sine\|triangle\|square（默认 sine）；undefinedAreas clamp\|wrap\|transparent（默认 clamp）；seed ≥ 0（默认 7）。PS 波浪：N 个带种子的生成器把 x 沿 y 位移、y 沿 x 位移后取平均——整数哈希跨引擎一致，同一种子处处同位移 |
| `tilt-shift` | `blur`, `angle?`, `center?`, `band?`, `falloff?`, `bokeh?` | 跨梯度方向的一条全清晰带（angle 0 = 水平带，上下模糊；±180°）；blur 0..250 px 从带缘向外到过渡距离线性爬升；center/band/falloff 为轴向跨度的 0..1，默认 0.5/0.2/0.3 |
| `iris-blur` | `cx`, `cy`, `rx`, `ry`, `blur`, `angle?`, `feather?`, `bokeh?` | PS 模糊画廊光圈模糊：椭圆清晰核（cx/cy 为心、rx/ry 半轴、±180° 旋转）——椭圆内半径为 0，经羽化环（短半轴的 0..1，默认 0.5）爬升到 blur（0..250 px）后保持；半径图与场景/移轴走同一变半径采样器 |
  `bokeh`（PS 模糊画廊散景效果，三种画廊通用）：`{ brightness?, saturation?, threshold? }` 各 0..1——阈值以上的高光经模糊保持亮度与色度（按峰值通道选择，饱和灯也入选），光以效果的完整模糊扩散、按局部模糊占比落点（清晰核内不出现）
| `radial-blur` | `amount`, `mode` (`spin`/`zoom`), `centerX?`, `centerY?` | 经典径向模糊——16 个最近邻采样取平均（粗采样就是它的味道）；spin = 弧度角 0..360（圆心保持不动）；zoom = 径向扩散百分比 0..200；中心默认画布中心 |
| `halftone` | `size`, `shape` (`circle`/`dot`/`line`), `contrast?`, `color?`, `background?` | 半调图案生成器：单元网格（`size` 1..128 px），每个标记按其单元平均亮度定大小（contrast −100..100 绕中点重塑）；`color` 落在 `background` 上（默认黑/白）；alpha 不动 |
| `camera-raw` | `exposure?`（±5 档）、`contrast?`/`highlights?`/`shadows?`/`whites?`/`blacks?`/`temperature?`/`tint?`/`saturation?`/`vibrance?`（±100）、`calibration?`（6 原色）、`mixer?`（8 色带 hue/saturation/luminance 数组）、`parametric?`（阴影/暗调/亮调/高光）、`grading?`（4 轮 + 混合 0..100 + 平衡 ±100） | Photoshop 自家 Camera Raw 的实测滑杆颜色（见下方实测表说明）；对比度/高光/阴影按图像自身亮度选表 |
| `add-noise` | `amount`, `gaussian?`, `monochromatic?`, `seed?` | 0.1..400；有种子即稳定 |
| `grain` | `amount`, `size`, `seed?` | 0..400 / 1..10 单元像素；有种子 |
| `vignette` | `amount`, `feather` | 0..1 强度，0..1 衰减 |
| `bloom` | `size`, `threshold`, `intensity` | 1..100 / 0..255 / 0..1 |
| `dither` | `matrix`（`bayer2`/`bayer4`/`bayer8`），`strength` | 0..1 |
| `scanlines` | `spacing`, `thickness`, `opacity` | 1..16 像素 / 1..spacing / 0..1 |
| `tonal-contrast` | `highlight`, `mid`, `shadow` | 各 −100..100 |
| `sharpen` | `amount`, `radius` | 0..100；1..10 像素反锐化蒙版 |
| `denoise` | `strength` | 0..100；3×3 中值 |
| `denoise-nlm` | `strength`、`preserveDetails?`、`colorNoise?` | 各 0..100（默认 50/50）；快速非局部均值——7×7 搜索窗、5×5 图块，积分图实现；亮度按 Rec.601 Y 去噪，色度（相对 Y 的 Cb/Cr 偏移）联合去噪、用独立的滤波强度；`strength` 决定滤波强度（h = 2 + strength，0..255 亮度尺度），`preserveDetails` 在结构处抑制 h（100 ≈ 平滑量 ÷10），`colorNoise` 缩放色度趟（亮度的 0.4×..3×；0 = 色度不动）。混合量即图层不透明度 |
| `lens-correction` | `distortion` | −100..100；±100 让角点移动其到中心距离的 35%（桶形 ↔ 枕形） |
| `chromatic-aberration` | `amount` | 0..100；红通道向心采样、蓝通道离心（偏移随 r² 增长，100 时角部约 1.1 px） |
| `defringe` | `purpleAmount`、`purpleHueLow`、`purpleHueHigh`、`greenAmount`、`greenHueLow`、`greenHueHigh` | 数量 0..100，色相范围 0..360°（下限 > 上限表示穿过红色回绕）；范围内像素按 数量×饱和度 向其亮度收拢 |
| `lens-vignette` | `amount`、`midpoint` | −100..100 / 0..100；校正型——±100 为角部 ±1.98 档曝光（distance^4.3 衰减；中点 < 50 更向内延伸） |
| `calibration` | `shadowTint`、`redHue`、`redSaturation`、`greenHue`、`greenSaturation`、`blueHue`、`blueSaturation` | 各 −100..100；阴影（l < 0.35）在色相环上偏移 ±21.6°，三原色各自旋转 ±15°、缩放饱和度 ±45% |
| `lens-effects` | `effect`（anamorphic/starburst/mist/prism/bokeh/volumetric）+ 单一设置结构体：`threshold` 50..100、`flareAmount`/`flareLength`/`flareBlue`、`starAmount`/`starLength`/`starPoints`/`starAngle`、`mistStrength`/`mistSize`、`prismAmount`/`prismCopies`/`prismOffset`/`prismAngle`/`prismBothWays`/`prismBlur`/`prismFringe`、`bokehRadius`/`bokehBrightness`/`bokehRing`/`bokehShape`（round/hexagon/oval/cats-eye）、`volumetricAmount`/`volumetricDecay`/`volumetricLength`/`volumetricX`/`volumetricY` | 六种光学件在线性光里、从画面自身的光出发（Compositor LensOptics 的 CPU 移植）：带镀膜蓝移的变形宽银幕耀斑、光圈衍射星芒、黑柔扩散、带色散边缘的棱镜重影、成形焦外光斑，以及体积光——godrays 朝光源行进（默认取画面自身最亮源按亮度加权重心，或 `volumetricX/Y` 0..1 固定，−1 = 自动），32 个采样带逐步衰减，跑在下采样代理上，按光源本色着色。全部字段增量可选；缺省走内核默认 |

模糊、动感模糊、镜头校正与去色差会移动覆盖；它们需要缓冲区尺寸
（模糊：确定性三趟盒式；镜头：绕中心的后向映射双线性；去色差：
逐通道径向重采样）；`denoise-nlm` 也读取邻域（积分图 NLM——开销约
49 个位移 × 2 趟 O(N) 积分，随面积而非半径增长）。`add-noise`/`grain`
带种子（mulberry32），图案跨会话稳定。

`camera-raw` 走 **Photoshop 实测的 Camera Raw 表**：763 条 17³ RGB
LUT（曝光 −5..5、白平衡 9×9、各 ±100 档位、按图像亮度自适应的
对比度/高光/阴影、8 色带 HSL 混色器、校准原色、参数曲线、颜色分级
轮），以 `assets/camera-raw-tables.gz` 内置（由 Compositor 的 MIT
许可 `CameraRawTables.bin` 重新打包——© Wonder Assembly LLC，从
Photoshop 实测）。每个非零滑杆成为一个混合 stage；全部 stage 按设置
+图像合成进一条 33³ LUT 后逐像素应用——8-bit 路径按字节三线性，深路径
在 float 坐标上查值（HDR 走 normalize → LUT → restore）。使用该类型
的渲染需要表已加载；缺表时大声拒绝而不是近似。

### 可编辑文本（加法字段，不限版本）

图像图层可携带 `text`：`{ content, font（CSS 字体）, size（像素，1..1000）,
color [r,g,b], align（left|center|right）, boxW?, boxH?, lineHeight?,
letterSpacing?, direction?, bold?, italic?, path?, runs?, originX?,
originY? }`。`direction: "vertical"` 即直排——直立字形自上而下成列、列自
右向左（行距作列距）。`bold`/`italic` 为伪粗/伪斜（canvas 字体速记；PSD
导出 fauxBold/fauxItalic）。`path` 是路径文字：文档空间折线，字形逐个居
中其上并按切线旋转（PS 路径文字）；存在时由路径支配排版，align/box/行距
被忽略。像素是该规格的光栅化——编辑
即重栅（编辑器文字工具两者同写）。`boxW` 是段落框宽（文字工具拖拽出的
段落文字）；文本在 `boxW` 处贪心换行，缺省时按画布边缘换行（点文本）。
`lineHeight` 是行距倍率 ×字号（0.1..10，缺省 1.25，即 PS 的行距）；
`letterSpacing` 是字间额外像素（−100..500，即 PS 的字距；两者均校验）。
对齐在每个换行行内相对换行框放置。`runs` 是带样式分段的
数组 `{ text, color?, font?, size? }`，其拼接必须等于 `content`（会校验）；
省略字段继承规格级取值。编辑器按行粒度编辑（逐行着色对话框）；格式本身接
受任意分段，agent 可经 ops/JSON 写入任意样式文本。不支持 run 的读取器降级
为规格级统一样式。`originX/Y` 记录文本块起点，保证再编辑时原地重光栅化。

### 可编辑形状（加法字段；`subpaths` 需版本 10）

图像图层可携带 `shape`：`{ kind: "rect" | "roundrect" | "ellipse" |
"line" | "path", x0, y0, x1, y1（图层本地像素）, color [r,g,b], radius?（圆角）,
smooth?（圆角平滑）, points?（path）, subpaths?（path，v10）}`。
与文本同理，像素是该规格的光栅化——形状工具两者同写，再编辑（颜色/尺寸/
圆角半径/圆角平滑）经同一几何代码重光栅化。光栅带抗锯齿：每个像素取形状
在亚像素网格上覆盖的份额（光栅不超过 256² 像素用 8 × 8，到 2048² 用
4 × 4，到 4096² 用 2 × 2，再大只取中心一点），曲线处平滑，落在像素
边界上的边保持锐利。`smooth: true` 画 Figma 式
60% 平滑圆角（三次曲线–弧–三次曲线构造；过渡沿每边跨 1.6× 半径）；
缺省/false 为普通圆形圆角。`line` 的端点是本地线段；线宽 `lineWidth`（1..5000，缺省 2），线型 `lineStyle`（solid | dashed | dotted），端点 `lineCap`（butt | round | square；点线强制圆头）。
`path` 是钢笔工具的产物：`points` 为 ≥ 3 个图层本地锚点构成的闭合
路径（x0..y1 同步拍平后包围盒），拍平后按 even–odd 规则填充。锚点
`{ x, y, h1?, h2? }` 可携带同空间的立方手柄——`h2` 伸向下一锚点、
`h1` 来自上一锚点；缺省即直线段（角点）。只认识四种矩形族 kind 的旧
读取器会拒绝 `path` 形状。

`stroke` 即 PS 的 图层 › 描边：`{ width 1..500
图层本地像素, color [r,g,b], align: "center" | "inside" | "outside"
（缺省 center）, style: "solid" | "dashed" | "dotted"（缺省 solid）}`。
在 `path`（v10）上它是沿拍平边界的距离带（距离度量天然圆角连接；虚线
相位每条子路径重起，PS 节奏：虚线 3w/2w、点线 0.5w 圆点/2w）：inside
只重着色填充的边缘带，outside/center 把覆盖扩展到边界之外；重叠处描边
色优先。在 `rect`、`roundrect`、`ellipse` 上它是内部描边，画法同
Compositor：从形状自己的边向内 `width` 宽——轮廓外的距离带宽取两倍、
只留内侧一半，并裁在填充之内——所以图层的框从不变大；宽度超过短边的
一半时封顶到那里（两侧正好在中线相接）；`align` 不起作用；抗锯齿的
外缘只有描边色，不透出填充色。`line` 忽略 `stroke`：它本身就是一条线。

`alignEdges?: boolean`（加法字段）是对齐边缘：渲染时把形状画出的范围
——填充的，或描边伸出填充时描边的外缘——贴到整图层像素上：左、上取
最近的像素（半像素进位），宽、高同样取整，整个几何平移并缩放进这个
框。描边保持宽度，曲线仍是曲线，不足半像素的一边保持原尺寸。存储的
几何从不改动，没有这个字段的图层照原样渲染；编辑器的形状工具与钢笔
按选项栏的「对齐边缘」写入它。

`subpaths`（v10）是多子路径形式，即 PS 的路径布尔工作流：
`[{ op, points }, …]`，`op` 为 `combine | subtract | intersect | exclude`
之一——该子路径在填充期与之前的面积合成（并集/挖除/保交/异或）。
**首个子路径恒为 combine**（PS 自己的规则：单独一个"减去"形状也要画
出来）。`subpaths` 存在时它就是几何的正本（渲染与锚点编辑都读它）；
`points` 保留为单子路径简写，供旧文件与简单钢笔路径使用。图层一旦
携带 `subpaths`（或文档携带 `paths`），写入方即把 manifest 升到 10。

### 文档路径（v10）—— 路径面板

可选的顶层 `paths` 数组：`{ id, name, subpaths }`——命名的文档级路径，
几何为文档像素，独立于任何图层（`subpaths` 与上面的形状/操作语义一致；
`id` 在路径内唯一，`name` 1..80 字符），至多 1000 条。路径本身不渲染
任何东西；它们是 载入选区（路径→选区）、钢笔描边路径与 agent 侧操作
的几何载体。

### 智能对象变形（导入即烘焙）

放置的智能对象其放置图层描述符带自定义变形（`warpStyle = warpCustom` +
4×4 `meshPoints` 包络——圆柱/自定义变形族）时，导入**将变形烘焙进图层
像素**：图层图像即变形结果、尺寸为其文档像素 bounds、transform 为该
矩形。曲面为网格四条边界三次 Bezier 的 Coons patch（经 32×32 细分网格
逐目标像素逆映射）。ag-psd 对这类文件整个丢层，导入走原始记录走查
（`readPsdPlanes`）——同源记录也喂给 `smartSource` 链。烘焙对照
Photoshop 自身合成验收（平场精确一致；偏差集中在锐利变形边缘——另一
重采样器的签名）。

### 专色通道（可加，任意版本）

可选顶层 `spotChannels` 数组：`{ name, file, color? }` —— 从 PSD/TIFF
导入带出的油墨通道（Photoshop 的专色）。每个 `file` 为项目相对的不透明
8-bit PNG，灰度存于 RGB（`images/spot-N.png`，白 = 全油墨；灰度即墨的
密度）；`name` 为源文件中的通道名。`color: [r,g,b]` 为油墨显示色——合成
渲染把 `颜色 × 密度` 叠印在扁平结果之上（PS 的专色预览；PSD 导入默认
黑，直到设置颜色）。无色的专色只保留数据。密度 1 涂满墨色，0 不动合成。
loader 对 `file` 按 images/ 路径同样关押校验。

### 参考线（加法字段，不限版本）

可选的顶层 `guides` 数组：`{ id, axis: "horizontal" | "vertical", position }`
——至多 1000 条，位置在 ±1,000,000 文档像素内。参考线只是对齐辅助，绝不
影响渲染。文档路径的子路径各携 ≥2 个锚点（T16：矢量笔画——PowerStroke
缎带或按交点擦除的分割合法地只有两个；填充在栅格化时照旧跳过 <3）。

### 透视助手（加法字段，不限版本）

可选的顶层 `perspective`：`{ mode: "one" | "two" | "three", horizon,
vanishingPoints }` —— 透视助手绘画辅助（T13）。`horizon` 是文档像素里的
视平线 y；`vanishingPoints` 按 mode 恰好 1/2/3 个点（±1e6 内），三点透视的
第三个可离地平线（天点/地点）。与参考线一样绝不影响渲染：编辑器叠加层画
辅助射线，开启 透视吸附 后笔迹在采集时投影到最近消失点射线——记录的笔画
重放仍逐位一致。经 `setPerspective { perspective | null }` 设置（整块替换，
null 剥除）。

### 版本 2 —— 组、剪贴蒙版、图层效果

v2 字段全部可选；但只要出现任何一个，manifest 的 `version` 必须为 `2`
（带 v2 字段的 v1 文件会被拒绝）。

- **图层组。** `isGroup: true` 的图层不携带 `imageFile`/`adjustment`。子图层
  经 `parentId` 引用组，按数组顺序渲染，且**组是直通的**——组的 `opacity`
  乘进每个后代自身的 opacity，子图层直接与组下方的背景混合（不做隔离）。
  环与未知父级会被拒绝——所以对组执行 `removeLayer` 会连同它任意深度的后代
  一起删掉（2026-12-09 之前会把子图层留在一个已经不存在的父级上）。
- **剪贴蒙版。** `clipTo: "<layerId>"` 将图层 alpha 乘以所引用非组图层的覆盖
  （其像素、变换、光栅蒙版与自身剪贴链——连同其 opacity——无论可见与否）。
  自引用、环与超过 256 跳的链会被拒绝。剪贴按 id 成立，与图层位置无关。
  `removeLayer` 与 `reorderLayer` 只整理自己改动到的部分：落进剪贴栈内部的
  图层（紧贴基底之上，或夹在该栈两层之间）并入该栈；基底被删、或操作前成立
  而操作后不再成立的剪贴会被解除；同一栈内的链保留；操作前就已不在基底之上
  的剪贴保持原样。PSD 导入还会在纯图像子层（无效果、
  无蒙版、无混合模式）上写入 `clipFold: true`：该子层不再作为独立图层绘制，
  而是折叠进基底的源——在预乘空间中合成到基底之上、只采纳折叠后的直色并
  保持基底自身的 alpha（子层墨迹替换基底颜色，其 opacity 由折叠吸收）——
  从而不再盖在基底的 under 效果之上。手写 manifest 也可同样设置该标志
  （两引擎折叠一致；不满足纯图像形状的仍走 alpha 乘法路径）。
- **图层效果。** `effects` 持有相互独立的 `stroke`（size 0..500、color、
  opacity、`inside`，可选 `position: "inside" | "center" | "outside"`——
  PS 描边对齐方式；可选 `union`，由 PSD 导入写入：描边的外侧条带与图层的
  抗锯齿边界像素按并集（union）共享——以 `clip(t/(1−a))` 画在图层之下，
  条带与字形恰好填满该像素——而普通 under 合成会在边缘留下背景色渗入；
  可选 `gradient: { angle, stops: [{pos, color}] }`，由 PSD 导入对渐变填充
  描边写入——环带沿图层边界（gradientOverlay 的轴）绘制渐变而非纯色；
  `reverse` 已烘焙进停靠点顺序）、`shadow` / `innerShadow`（angle、distance、blur、
  color、opacity——PS 遮挡约定：阴影画在图层自身带边距栅格的 alpha 补集内，
  因此带凹口的剪影其凹口读到的会是阴影色而非页面底色；平坦的带凹口模块
  （票券）要么不加阴影，要么把凹口拆到独立图层）、`colorOverlay`（color、opacity）、`gradientOverlay`
  （angle、`stops: [{pos 0..1, color, a?}]` 升序、≥2 个——沿用渐变映射的约定；`a`（v11）为
  每停靠点不透明度 0..1，即 PS 渐变的不透明度停靠点，默认 1——沿渐变轴线性插值并缩放
  渐变的 alpha）、
  `patternOverlay`（`patternFile`——路径监狱内的项目相对 PNG，按 `scale`
  1..1000% 于其原生像素尺寸在文档空间平铺，`opacity`、可选 `blend`
  （v6——图案瓦片的 Photoshop 混合模式，默认 source-over）；图案填满
  图层的覆盖范围）、`satin`（color、opacity、angle、distance、blur；可选
  `contour`——0..255 的 `{x,y}` 曲线，从远端读入——、`invert`、`blend`）、
  `bevelEmboss`（`style: "outer" | "inner" | "emboss" | "pillow" |
  "stroke"`、size、depth 0..1000、angle、`altitude`、`technique:
  "smooth" | "chiselHard" | "chiselSoft"`、`direction`、`soften`、
  `contour`——等高线元素的曲线，作用于高度剖面——、`contourRange`
  0.01..1（可选，PS 默认 0.5——等高线在高度上的输入窗口：0.5 读
  `2h−1`，1.0 读 `h`）、`glossContour`——
  明暗部分的曲线——、highlightColor、shadowColor、opacity）与
  `outerGlow` / `innerGlow`（size 0..500、color、opacity；可选
  `technique: "softer" | "precise"`、`spread`、`range` 0.01..1（PS 默认
  0.5）、`contour`、`gradient.stops`——发光的颜色沿其强度展开，首个色标
  贴住边缘——、`blend`；内发光另有 `source: "edge" | "center"`）记录；
  每个都接受 `enabled: false`——隐藏但保留参数。效果在合成期渲染，
  跨目标一致：底层效果（投影、外发光、外描边、浮雕对的外侧半）以
  自身的混合模式对文档背景混合——屏幕发光会提亮图层之下的内容。

调整只重映射颜色——**alpha 永不被触碰**（模糊类会在画布范围内重新分配既有
覆盖）。`opacity < 1` 时结果与源按强度混合：
`out = src + (adjusted − src) · strength`。

### 版本 3 —— 组蒙版

组可以携带与图像图层相同的 `mask` 记录。只要有组带蒙版，manifest 的
`version` 必须为 `3`（带组蒙版的 `2` 文件会被大声拒绝，v2 读取器永远不会
错误渲染它；`compo apply` 的 `setMask` 与编辑器的蒙版绘画会自动升级版本）。 `.dpx`（DPX，SMPTE 268M——未压缩 10-bit 打印密度 log RGB，胶片扫描仪的封装；RLE 压缩和小端文件响亮拒绝）同样按深图层入库。

- **组蒙版是文档空间的**：蒙版 PNG 拉伸至整个画布（同调整图层蒙版），
  不跟随任何子图层的变换。白 = 显现、黑 = 遮挡——蒙版的 luma 平面以
  精确的 ImageData 数学缩放组子树的 alpha，因此带蒙版的组跨目标逐位
  一致，软边也不例外。
- **渲染。** 带蒙版的组做隔离：子树先渲染到暂存面（每个子图层保留自身
  opacity），蒙版缩放该面的 alpha，然后组的 `opacity` 作用于整体。无蒙版
  的组保持直通——100% 不透明度的组仍与未分组逐位一致。

**色彩空间。** 全程 sRGB，直通（非预乘）RGBA8——当文档携带深色深像素
（见下）时为 float 平面，同一 sRGB 编码简单地延续到 1.0 之外（扩展 sRGB，
HDR 高光）。

### 版本 4 —— 活蒙版

图层可携带 `maskSourceId`：另一个图像图层的 id，其像素作为本图层 alpha
的门控，且是活的。任何图层携带它时 manifest 的 `version` 必须为 `4`
（`compo apply` 的 `setMaskSource` 与编辑器的命令面板命令会自动升级版本；
带活蒙版的 `3` 文件会被大声拒绝）。

- **语义。** 源图层渲染到文档空间（含它自己的变换、光栅蒙版与活蒙版
  链——loader 保证链是 DAG，拒绝环与超过 256 跳的链），其预乘 luma
  （白 = 显现、透明 = 遮挡）以与光栅蒙版相同的精确 ImageData 数学缩放
  目标图层的 alpha。门控在每次合成时重估——编辑、移动或重蒙版源图层都会
  即时生效。组图层不可携带；源必须是像素图层（不能是调整层）。
- **Op 接口。** `{ op: "setMaskSource", id, sourceLayerId: "…" | null }`
  建链或清除；未知源、自引用与环会抛错，批次保持原子。

### 版本 5 —— 深色深（16-bit / HDR 像素）

PNG 自身的位深（或 `.exr` / `.hdr` 扩展名）标明图层的种类——manifest 字段
不变。深文件要求 `version: 5`；引入深像素的 ops 自动升级版本，引用深文件的
v4 文档会被大声拒绝（v4 读取器会悄悄把它降到 8-bit）。

- **16-bit PNG**（`images/<id>.png`，RGBA16）：深层。sRGB 编码，每样本
  0..65535。
- **EXR**（`images/<id>.exr`）：HDR 层。线性光半浮点 RGBA（EXR 自身的
  约定）；加载器为 float 管线编码为扩展 sRGB，1.0 以上的值作为 HDR 高光
  存活。
- **Radiance HDR**（`images/<id>.hdr`）：HDR 层，32-bit RLE RGBE。线性光
  共享指数尾数；加载器与 EXR 完全同路转换。旧式扁平行与标准 RLE 布局都能
  解码；此处写出的文件一律用 RLE。
- **相机 RAW 导入按 16-bit 显影**（LibRaw `-4`）——宽容度留给之后的
  色阶/曲线/Camera Raw，而不是在导入时烤进 8-bit 色带。HEIF 保持 8-bit。
- **蒙版恒为 8-bit 灰度 PNG**，与深层无关。

**渲染。** 携带任意深图层的文档经共享 float 管线合成（纯 TypeScript，
Node 与编辑器逐字节一致）：与 8-bit 文档相同的树遍历（组、剪贴、活蒙版、
效果），全部 24 种混合模式为逐像素 float，变换用 Catmull-Rom 重采样。
深数据上的调整层：

- 以约 16-bit 精度经探针法运行——8-bit 内核在移位探针上（抖动基底加
  0/1/2/4 步）求值后按直线拟合重建，非线性处（陡峭曲线）回退到折线；
- runsAtSixteenBits 类完全跳过探针往返、浮点直取：天然浮点的空间内核
  ——高斯/运动模糊、锐化、渐进模糊——直接在预乘浮点平面上求值（锐化
  的 RGB 钳到该像素 alpha，即预乘不变量）；点类闭式、四个 R7 色彩内核、
  色彩平衡的逐通道折叠加法、渐变映射按浮点亮度采样（不走 256 级取整）、
  自然饱和度的线性光形状、逐像素尾部（晕影、镜头晕影——校正类如曝光
  在 32 位域不裁剪——去边、抖动、扫描线、色调对比）、生成器（bloom 的
  亮部提取 + 浮点箱式模糊 + 滤色、denoise 的 3×3 平面中值、halftone 的
  网格标记、grain 与 add-noise 的种子确定性 mulberry32 序列）、几何重
  采样器（lens-correction 的双线性重映射、chromatic-aberration 的径向
  移位）、denoise-nlm 的机制走浮点、rgb-split 的光谱行进（平面自身的
  预乘值即其样本）、channel-mixer 走 32 位域（线性样本行百分比、
  const/200、不裁剪），以及 camera-raw 的量测表 LUT（浮点坐标）——
  **深走查上每一种调整类都已是浮点直取**；
- `exposure` 在 HDR 上是精确的：线性光 · 2^档位，经镜像扩展 sRGB 曲线，
  白以上的高光按比例缩放、永不削到白；
- 其他色调 op 在 HDR 平面上走 normalize → op → restore（逐像素最亮通道
  缩放），让 >1 的比值穿过 0..1 有界内核；
- 图层效果在抖动 8-bit 副本上渲染后回叠为 float（效果在途中经过 8-bit）。

**输出。** 8-bit 输出（默认渲染、JPEG/PDF）经确定性三角噪声抖动落
盘——深色带被量化成散布的单步值而非可见阶梯。已经落在 8-bit 台阶上的
色调（提升进深文档的 8-bit 内容）跳过噪声、逐字节保持原样。
`compo render --depth 16` 写 16-bit PNG（HDR 削到白）；`--exr` 写线性半
浮点 EXR、`--hdr` 写 Radiance RGBE，两者都保留 HDR；编辑器导出对话框在
深文档上提供三者。`compo probe --deep` / MCP `compo_probe { deep: true }`
直读 float 合成——0..1、HDR 可超 1、五位小数。

### 版本 7 —— 帧动画（GIF 时间轴）

图像图层可携带 `animation` —— 一条帧时间轴。每一帧都是 `images/` 下的
全画布 PNG（GIF 解码器在导入时把增量合成好，帧与帧独立），且图层的
`imageFile` 镜像 `frames[0].file`：不支持动画的读取器渲染静止首帧，
普通渲染（CLI、probe、MCP）确定性地停在帧 0。

```json
{
  "id": "bounce", "kind": "image", "imageFile": "images/bounce.f0.png",
  "animation": {
    "frames": [
      { "file": "images/bounce.f0.png", "delayMs": 100 },
      { "file": "images/bounce.f1.png", "delayMs": 200 }
    ],
    "loopCount": 0
  }
}
```

- **校验。** 动画要求 `version: 7`；frames 有 1..1024 项，每项是
  `images/*.png` 路径加 [20, 655350] 的整数 `delayMs`（GIF 以厘秒存
  延时）；`loopCount` 为 0（无限循环，NETSCAPE 语义）.. 65535；
  `imageFile` 必须等于 `frames[0].file`。帧文件可重复（复制帧共用
  一张 PNG）。
- **导入。** `addLayer { imageSource: "….gif" }` 解码 GIF（手写双目标
  编解码器——LZW、隔行、局部色表、透明、处置 0-3、NETSCAPE 循环），
  把每帧写成 `images/<id>.f<k>.png` 并设置动画块；单帧 GIF 按普通
  图层导入。超过 1024 帧或约 1 GiB 帧像素时导入拒绝。
- **Op 面。** `{ op: "setLayerAnimation", id, animation | null }` 是编辑
  原语——整块替换，重定时/删帧/复制都是调用方算好的数组编辑；该 op
  重新同步 `imageFile` 到新的首帧并把 manifest 升到 v7。`updateLayer`
  的 patch 永不触碰 `animation`（镜像不变量只属于专用 op）。
- **编辑器。** 时间轴条显示当前动画图层：播放/暂停（一个时钟按各自
  时刻表驱动所有动画图层）、逐帧延时、复制帧/删帧。导出 → GIF 以
  最上层可见动画图层为时间轴（其余动画图层停在各自播放头）；编码器
  与 `compo render -o out.gif` 共享（median-cut 调色板、逐帧延时、
  保留循环）。
- **播放不进 manifest。** 编辑器为每层维护瞬态播放头；渲染经合成器
  钩子选帧。深色文档（v5 像素）转 8 位前拒绝 GIF 导出。

### 文档时间线（v12）——动画是关于 t 的函数

无中生有线的时间维（docs/genesis.zh-CN.md 缺口 2）：不再用"帧=素材"
（v7 的逐帧 PNG），文档携带 `timeline`、图像图层携带 `keyframes`——
动画由结构**逐帧求值**，帧是确定的、改一个参数重渲染零漂移。

```json
"timeline": { "fps": 12, "frameCount": 48, "loopCount": 0 }
```

- **帧。** `frameCount` 帧中第 k 帧为 `t = k/(frameCount−1)`（单帧时间线
  停在 t=0）。帧延时为 `round(1000/fps)` ms（GIF 边界 20..655350 截断）；
  `loopCount` 沿用 NETSCAPE 语义（0 = 永久循环）。首次使用时 manifest
  升到 v12。
- **关键帧。** 每个图像图层可携带严格升序的 `keyframes`：
  `{ t: 0..1, x?, y?, width?, height?, rotation?, opacity?, easing?,
  along? }`。属性在**定义了它的**关键帧之间补间（列表内向前继承；
  无关键帧定义的属性保持图层的 manifest 值）。首关键帧之前/末关键帧
  之后，姿态钳制到端点已定义的值。
- **缓动** 作用在到达某关键帧的段上（默认 linear）：`linear` u；`hold`
  0（到达瞬间跳变）；`easeIn` u³；`easeOut` 1−(1−u)³；`easeInOut`
  `u<0.5 ? 4u³ : 1−(−2u+2)³/2`——只用 IEEE f64 运算，两引擎位级一致
  （parity 门是 `scripts/timeline-parity.mjs`：5 帧、0 delta、TS 对
  Rust）。
- **`along`** 沿已保存的文档路径（v10 `paths`）行进：图层 (x,y) 在路径
  上按缓动后的段位置采样（路径 u = 关键帧自身的 t），覆盖 x/y 关键帧
  属性。一层的所有 `along` 必须指向同一条路径；有关键帧骑行时
  `deletePath` 拒绝删除。采样即共享展平（tol 0.25、闭合环）+ f64 累计
  长度 + 线性扫描——两侧一致。
- **整数落点。** 姿态的 x/y/width/height 落在整数像素（`Math.round`；
  rotation/opacity 保持浮点）——原生渲染的整数偏移契约（亚像素摆放
  属于已记录的重采样边界）。
- **与 v7 互操作。** 携带帧交换 `animation` 的图层沿时间线线性推进：
  pick = `min(len−1, round(t·(len−1)))`。时间线不需要 v7 图层；没有
  时间线时 v7 GIF 导出照常（最上层动画图层驱动）。
- **导出。** `compo render -o out.gif` 把时间线渲染成 GIF；
  `compo render -o out.apng` 渲染全彩 RGBA APNG（手写容器：acTL +
  fcTL/fdAT、source 混合、ms 延时——TS 编码器为准；原生 APNG 编码器
  属后续增量）。`compo render -o out.png --frame k` 把第 k 帧摆成静帧
  （不带旗标的静帧摆帧 0——沿用 v7 确定性约定）。深色文档在渲染期
  拒绝时间线。
- **Op 面。** `{ op: "setTimeline", timeline | null }`（doc 级整块替换）
  与 `{ op: "setKeyframes", id, keyframes | null }`（逐图层整块替换；
  要求 `doc.timeline`）；首次使用时都升到 v12。

### 色板（v12）——作为数据的色彩系统

`doc.swatches` 是命名调色板列表：`{ name: 1..80 字符, colors: ["#rgb" |
"#rrggbb", ...] }`（名称唯一、≤256 个色板、每个 ≤64 色）。它把项目的
色彩系统随 manifest 携带，让一批图层可以一致地（重新）盖章：

- **Op 面。** `{ op: "setSwatches", swatches | null }`（整块替换）与
  `{ op: "paletteApply", id, swatch, index, target: "fill" | "stroke" |
  "text" }`——target 把颜色盖到图层的 `shape.color` /
  `shape.stroke.color` / `text.color` 上（`#rgb` 自动展开；是拷贝而非
  活引用——改了色板需重新盖章）。两个 op 首次使用都升到 v12；loader
  以同样的规则校验 `doc.swatches` 的形状。
- **布局抓手**（同属无中生有增量）：`{ op: "alignLayers", ids,
  to: "canvas" | "group", edge: "left" | "hcenter" | "right" | "top" |
  "vcenter" | "bottom" }` 把变换框对齐到画布或组并集的边/中心；
  `{ op: "distributeLayers", ids, axis: "x" | "y" }` 把 ≥3 个图层的中心
  在两极之间均匀分布（两极保持不动）。边界来自变换框（未覆盖时用
  PNG 头的自然尺寸——两侧读同一文件头）；x/y 落整数。纯几何——
  旋转/混合模式不动。

### CMYK（印刷）

文档保持 RGB；印刷在导出或探针时经 ICC 输出 profile 发生——profile
永远不进 manifest。`compo cmyk list` 列出本机的 CMYK 输出 profile
（Windows 每台机器都在 System32/spool/drivers/color 自带 SWOP——
RSWOP.icm；更多目录用 `COMPO_CMYK_PROFILES`，`;` 分隔）。引擎自己读
ICC profile——v2 的 lut16Type（`mft2`）与 v4 的 `mAB `/`mBA ` 管线
（曲线、参数曲线、伽马、查找表、矩阵、多线性 CLUT）——不依赖系统色彩
服务、无下载。转换为介质相对色度（Photoshop 默认）：PCS 白在入口缩放到
profile 的纸白、出口再缩回（校样里纸白即屏上白）。

- `compo render <dir> --cmyk [profile]` ——先按纸白平展，再分离成油墨
  百分比写出无压缩 CMYK8 TIFF；
- `compo render <dir> --cmyk-jpeg [profile] [--quality 1-100]` ——同样的
  油墨写成 Adobe CMYK JPEG（APP14、transform 0；分量反存，255 = 无墨——
  Photoshop/InDesign 和所有 PDF 阅读器都认的形态）；
- `compo render <dir> --pdf-cmyk [profile]` ——单页印刷 PDF，内嵌该
  JPEG 作为 DCTDecode DeviceCMYK 图像；
- `compo probe <dir> --at x,y --cmyk [profile]` ——每个点额外给出
  `{c, m, y, k}` 油墨百分比；
- MCP `compo_render { format: "cmyk" | "cmyk-jpeg" | "pdf" | "pdf-cmyk",
  cmykProfile?, quality? }`；
- 编辑器导出对话框同样提供 CMYK TIFF/JPEG/PDF（任选本机已装的
  profile），CMYK 面板（校样颜色 / 溢色警告）在画布上实时软打样——
  33³ 点阵的 proof / 溢色警告 / 标记三张表，溢色 = 往返后某通道偏移
  超过 10 个灰阶（参考端的规则）。软打样只影响显示，文档像素不变。

### 限制

| 限制 | 值 |
|------|---|
| 画布边长 | 30,000 px |
| 画布面积 | 随 RAM 缩放：下限 200 MP、上限 800 MP（按每像素约 20 字节的工作集、允许一半内存） |
| 图层数 | 10,000 |
| manifest 大小 | 4 MiB |
| 曲线点数 | 32 |


## 打包项目（.compozst）

开放文件夹是项目格式本身；pack 只是套在外面的传输/存储壳。`compo pack
<dir> [-o out.compozst]`（或 MCP 的 `compo_pack`）写出单个 zstd 工件；
`compo unpack <archive> <dir>`（`compo_unpack`）逐字节还原文件夹。容器：
一个 zstd 帧包着 `"COMPO-PACKED 1
"` + u32LE 头部长度 + 头部 JSON
（`{ format: "compo-packed", version: 1, entries: [{ path, size }] }`）+
按 entries 顺序拼接的原始文件内容——文件夹下的全部普通文件，路径相对
项目、正斜杠。unpack 执行加载器的路径监狱（拒绝 `..`、绝对路径、反斜
杠转义）。

## 安全模型

- **先验证，再做任何事。** 加载器拒绝非法结构、越界值、缺失资产、绝对路径和
  `..` 穿越——并且把*所有*问题一次列全，而不是只报第一个。
- **原子写入。** 变更一律走 ops（`compo apply` / MCP `compo_apply`）：ops 先
  作用于内存副本，结果完整重验证，然后 `manifest.json` 经 tmp + rename 替换。
  失败的批次绝不写 `manifest.json`（验证失败前已拷入或已合成的像素文件可能
  遗留为未引用状态——没有图层指向它们之前不具任何意义）。
- **路径监狱。** 所有文件引用都是项目相对路径、相对项目根解析；任何东西都
  逃不出去。

### 纯色图层（v25）与色调分带

带蒙版的一块平色，过去是一张全尺寸 PNG；现在是一个数字：

```jsonc
{
  "id": "skin", "kind": "solid",              // v25：没有 imageFile
  "solid": { "color": [204, 172, 153] },      // 0..255 RGB，不透明
  "transform": { "x": 0, "y": 0, "width": 512, "height": 512 },   // 可选：缺省 = 整个画布
  "mask": { "file": "images/skin.mask.png", "enabled": true, "linked": true }
}
```

纯色层铺满自己的 transform 矩形——旋转、翻转、摆放与图像图层同一套；缺省矩形就是画布——并且和任何像素图层一样可以带蒙版、剪贴（既可作被剪贴层，也可作剪贴基底）、`opacity`、`fillOpacity`、混合模式与图层效果。导出 PSD 时按它所代表的像素写出。改它就是改一个数字：`updateLayer { id, patch: { solid: { color: [r, g, b] } } }`。含纯色层的文档是版本 25——旧读取器大声拒绝，而不是把这一层丢掉。

`toneBands` 量出一片区域的色调，写成纯色层。它造的每一层都带一份**配方**（recipe）：这一层是怎么做出来的，所以能再做一遍。

```jsonc
"recipe": { "op": "toneBands", "part": "tone 3", "by": "agent", "at": 1764100000000,
            "params": { "source": "photo-base", "levels": [16, 28, 44, 124], "blur": 4,
                        "curve": [{ "level": 16, "color": [23, 15, 12] }, /* … */] } }
```

`recipe` 是加法字段（不限版本——渲染从不读它）：`op` 是操作名，`part` 是这一层在它的输出里是哪一块，`params` 是输入，确定性的操作带 `seed`，`by` / `at` 是谁在何时跑的。没有配方的层是手画的，或者出自没留记录的操作。编辑器的 图层 › 纯色…、色调分带… 与 顺着场铺笔触… 写同样的记录，`by: "owner"`。

### 顺着方向场铺笔触

`fieldStrokes` 沿着在图像上**量出来的**方向场规划笔刷笔画，把它们写成一个 新的图像图层，落在 `source`（或 `above`）之上。方向场是来源亮度的结构张量，在半径 `radius` 的方框内取平均，并且只在区域自身的像素上测（`mask`，与 `toneBands` 相同；不给时 = 来源有透明像素就取它的不透明像素，否则整个画布）——所以抠图外侧的硬边不会带偏边缘处的笔画。种子撒在一张抖动的半偏移网格上，间距 `spacing` px；每个种子沿流场向两侧各追踪一段，合起来是它的 `length`，出了区域、或者方向的可信度掉到 `minCoherence` 以下就停。一笔取沿它自己路径的平均亮度最接近的那个色阶的颜色：色板从 `palette.from`（缺省为来源）上量，量法同 `toneBands` 的曲线（`bands` 档，或给定 `levels`，经过 `palette.blur` 的低通——这里是 1 px，色调分带取 4：色板要平静的场，发丝要它自己的明暗），或者直接给 `palette.colors`。同一个 `seed` 每次规划出同一批笔画。

写入这份规划有两种方式：

- **笔画作为数据（缺省）。** 规划落成图层的 `strokes`（格式 v13），由原生绘画引擎重放——一次一笔，所以要先构建引擎，几千笔就慢；超过 10000 条时 op 被拒，并提示用 `bake`。
- **`bake: true`。** 规划由共享的笔刷引擎在进程内栅格化，图层带一份 `recipe` 而不是记录：没有上限（408×408 上约 18500 笔 2.3 秒）。配方记下每个参数解析后的值、色板是怎么要的与量到了哪些色阶，以及种子。

```jsonc
"recipe": { "op": "fieldStrokes", "by": "agent", "at": 1764400000000, "seed": 7,
            "params": { "source": "photo-base", "radius": 6, "spacing": 4, /* … 每个参数 … */,
                        "palette": { "bands": 5, "stops": [{ "level": 60, "color": [61, 57, 54] }, /* … */] } } }
```

两种模式的像素并不相同：记录里的笔画在压力小的地方变窄，烘出来的笔画在那里变淡。编辑器的 图层 › 顺着场铺笔触… 先按 100% 显示规划，再写入烘焙的结果（`by: "owner"`）；来源不透明时，它写出的像素与 op 的 `bake` 完全相同。带软边的抠图，两个光栅器解码得略有差别，软边之内的笔画在两面可能不同。

### 是什么做出了这一层：每个烘焙类 op 上的配方

配方说明图层的像素是怎么做出来的，所以能再做一遍。写配方的有三类：

- **自己测量并写出图层的 op**——`toneBands`、`fieldStrokes`——记下解析后的参数、种子，以及量到的结果（曲线、色板的色阶）。
- **每一个只凭参数就造出一层像素的 op**，都会被盖上 op 原样：`replaceImage`、`importImage`、`setStrokes`、`setLayerAnimation`、`warp`、`contentAwareScale`、`contentAwareMove`、`puppetWarp`、`frequencySeparate`、`cleanMatte`、`softenBoundary`、`applyLensProfile`、`applyImage`、`calculations`、`faceRender`、`faceOutline`。之后又一个这样的 op 落在同一层上，配方就被换掉：现在做出这一层的是它。不盖的：笔刷类 op（笔画是往图层上添）、`paintProcedural`（除非另说，它落在图层已有的透明度之内）、`faceDetail`（只重画指定区域）。
- **编辑器的对话框**——色调分带…、顺着场铺笔触…——`by: "owner"`。

`compo recipe <dir> <layer>` 与 `compo_recipe` 把它读回来，作为 `rerun`：再做一遍这一层的批次。它带着记下的参数和配方的种子，用一个**新的 id**（`<layer>-again`），并且不带配方里只作为记录留下来的东西——`toneBands` 量到的曲线、`fieldStrokes` 色板量到的色阶；op 会重新量。对于读的是别的图层或文件的 op，重跑是精确的。对于变换图层自身像素的 op，配方记下的是变换和它的参数，输入是项目更早的状态——所以批次要交给一个新的 id，或者当时那一层的副本。两个引擎都盖配方：
经 `compo-rs apply` 跑一个烘焙类 op 留下同一份配方，`compo-rs recipe` 读回来的也一样
（`scripts/rust-ops-parity.mjs`、`scripts/rust-hygiene-parity.mjs`）。

**就地重跑（v26）。** 被盖配方的 op 里有六个是光栅变换——op 读的是图层自己的光栅，写的也是这一层：`warp`、`contentAwareScale`、`contentAwareMove`、`puppetWarp`、`cleanMatte`、`applyLensProfile`。它们的配方还记下 op 读的是什么，即 `input`：`{ file, stamp, transform? }`——它读的那一份图层文件（按 `size:mtimeMs` 的印记）和当时的图层位置。配方… 就靠它把这个配方*就地*重跑。编辑器找一份印记仍然对得上的文件——op 另写了新文件、把读过的那份留在原处时，就是文件本身（warp 与两个内容识别 op）；op 改写了自己那个文件时，只有快照留下的副本（另外三个）——在上面跑 op 自己的那一步像素处理（`src/raster-transforms.ts`：op 通道与编辑器共用一步），参数按对话框里显示的来，可以改。它写入图层并记一步历史；配方变成 owner 的，带着改过的参数和同一个 `input`，所以还能再重跑。参数照旧时，图层逐像素地回来。v26 之前写的配方没有 `input`，重跑不了，对话框会说明。配方记为自己输入的文件是被引用的文件——卫生不会把它列出来。Rust 的 `apply` 对它带的这几个 op 同样盖 `input`。

编辑器里，带配方的图层右键菜单里有 配方…：记录本身、复制为 op，对那两个对话框还有 重新打开…——用配方里的设置再开一次对话框，写入一个新的图层——对光栅变换的配方，另有一块可编辑的参数和 就地重跑（见上）。

### 项目卫生与历史快照

**卫生。** `compo prune <dir> [--delete] [--json]` 与 `compo_prune` 列出 `images/` 下没有被清单任何字段命名的文件——被命名的有图层像素、蒙版（停用的也算）、图案贴图、智能对象原件、动画帧、专色通道、修订的叠图，以及配方记着自己读过的文件——从大到小。列出本身就是这个命令：清单没有命名的文件，可能是后续阶段按文件读取的输入（人像的项目里有九个遗留，也有三个这样的输入）。`--delete` / `delete: true` 只删除列出来的东西，别的什么都不动——只在 `images/` 之内，要么全删要么一个不删，永远不碰清单。没有批次在跑的时候再用它：批次是先写文件、后落清单的。编辑器的 文件 › 项目卫生… 是同一份清单，对照的是内存里的文档，另有一个按钮删除勾选的文件。
`compo-rs prune` 的回答相同，删除之前会先为清单里还记着这个文件的快照把它留下。

**快照。** 编辑器的历史记录对话框（设置 › 历史记录…）把整个项目的命名快照存在 `snapshots/` 里：

```jsonc
snapshots/<id>/manifest.json    // 那一刻的文档
snapshots/<id>/snapshot.json    // { id, name, at, label?, files: { "images/a.png": "大小:修改时间ms" | "missing" }, kept: [...], lost: [...] }
snapshots/<id>/files/<rel>      // 某个文件的旧字节——只在它即将被替换时才留下
```

建快照只抄两份小文本。每一次写项目文件都先经过一道守卫——在编辑器里、在 op 通道里、在 `compo-rs apply` 里都一样——清单里记着这个文件的快照会把磁盘上的字节留下来——**前提是这些字节仍然对得上它记的印记**。决定只有一个，在共享核心里（`src/hygiene.ts` 的 `planKeep`、`judgeKeep`、`markKept`），两只手决定之前都把记录重读一遍，谁也不会覆盖对方保留的东西。被既不是这只手也不是那只手的东西改写过的文件（脚本、别的工具）已经对不上了：快照的东西已经不在了，这个文件被记为 `lost`；回到它时会照实说，并且不去动这个文件。印记是一个大小加一个毫秒：外壳报整毫秒，Node 报带小数的毫秒，同一毫秒就是同一状态——外壳的整毫秒盖住落在其中的读数，也盖住被双精度带进下一个整毫秒的读数（落在最后一丝毫秒里的时间）。回到 把留存的副本放回去，其余的核对印记，写回清单，然后重新打开项目——撤销栈从快照处重新开始，离开时的状态自己成为一个快照（`回到「…」之前`），所以什么都不会丢。`compo snapshots <dir>` 为 agent 列出它们，最新的在前；回到由编辑器来做。这个文件夹进不进版本控制由 owner 定；卫生命令从不碰它。

### 手绘肖像：照片 → 手绘肖像

`compo painted-portrait <dir> [params.json]` 与 `compo_painted_portrait`
把一张照片画成肖像，作为**一个 op 批次**——复刻线（`demo/paint/`、
`demo/portrait.compo`）花十一天手工做的事，在这里是几个 op，每层带配方：

| op | 造出什么 |
|---|---|
| `faceParse` | 照片的语义区域——照片没有解析时运行；只要给了 `parseRect` 也运行 |
| `portraitTone` | 三个绘画区域（肤色、头发、上衣），各自的底与色调层 |
| `portraitGlaze` ×1–3 | 一个区域的细部：照片自己的亮度（五官不挖）铺成灰阶的明暗值层，颜色以正片叠底 / 滤色的罩染层上——缺省三个区域都罩染（2026-11-29） |
| `fieldStrokes` ×3 | 上衣、头发、肤色的笔触——罩染之上用照片自己的色调、在落笔处量；色调层之上用它们之下色调层的颜色 |
| `portraitFeatures` | 罩染过的皮肤上，测量找不到的东西（珠宝、衣物的色相）；皮肤没罩染时，从量出的形状画眉、眼、唇、鼻和耳朵——只有有事可画时才运行 |
| `portraitInk` | 与色块对齐的线稿，以及颌下阴影——还有区域留给它描述时才落；三个区域都罩染时每一道边、每一根发丝都是画的，批次不落线稿 |
| `portraitDetail` | 罩染过的肤色之上的眼睛细部：睑线与睫毛、褶、下睑、带缘环、纤维、瞳孔与反光的虹膜、两角——照着照片量到的东西（`measurePortraitEye`）设计的笔画，比照片更明确（细部阶段，2026-11-29）。不落在没罩染的皮肤上；`stages: { detail: false }` 关掉它，`detail` 传它的旋钮 |

照片的像素**只被测量，从不被复制**：每个输出像素都是一个纯色图层的颜色乘以蒙版值，
或者是一笔；各层所依据的每个场，都是照片一片邻域的均值。这个批次和别的批次一样——`--print` 只打印不运行，
`--dry-run --preview` 先看再落，owner 在编辑器里逐层审阅。

```jsonc
// params.json —— 只对这一张照片成立的东西；其余都是内核的缺省值
{
  "source": "photo",                       // 照片图层（位于文档尺寸的图像层）
  "parseRect": [180, 80, 1070, 1260],      // 只解析照片的这个框
  "ink": "ink",                            // 线稿：藏在画下面，哪里还有区域留给它描述就在哪里对齐（只读，不写）
  "id": "painted",                         // 图层取 <id>-cloth、<id>-hair、<id>-skin——各带罩染和笔触
  "regions": { "bottomProbe": [600, 840] },
  "seed": 7
}
```

`parseRect` 很要紧：不管图层多大，解析器看到的都是一张 512² 的图，主体
把它填满时解析得更干净。在人像上量过：解析整张照片，一只耳朵几乎消失、
头发吞掉一侧肩膀；用围着主体的框，标签与手工那次的逐像素相同。存下来的
标签图始终覆盖整个图层（框外是背景）。`above` 指定画放在哪里（缺省：
照片之上，有线稿时在线稿之上），`names` 给三个区域起名，`keepInkVisible`
让原线稿在画之下继续显示，`stages` 关掉笔触、五官或线稿。

**只对某一张照片成立的东西是参数，绝不是缺省值。** 能干净解析的那个框，
是关于一幅图的事实：要给出。罩染盖住的地方，照片自己的珠宝和衣物色相
已经画进去了，所以 `jewellery`、`hueTint` 和线稿规则的盒子 `inkRules`，
是给落在罩染没盖住的区域上的东西的——或者给 11-27 的那条线——否则就不给。
笔画多宽、边界可以移动多远、低通有多宽，是内核自己的缺省值，在人像线上量出来的。

**`glaze`** 说细部画在哪里、怎么量。`glaze: false` 是 11-27 时的那条线：
一片片平涂的色调、从量出的形状重建的五官、贴在色块上的线稿。
`glaze: { regions: ["skin"] }` 只罩染脸——头发和上衣保留它们的色调层、
笔触所取的曲线和线稿。内核的旋钮放进同一个对象：`levels`（亮度档，一个区域）、
`step`、`sigma` 与 `range`（低通：`range: 0` 是普通低通，以上是保边的）、
`edge`、`glazes: false`（只要明暗值层）。

**图层栈**，自底向上：隐藏的辅助层（各区域的色调场，以及肤色可落笔的
地方），然后依次是上衣、头发、肤色三组——区域的底和它的一层色阶、它的
罩染（最暗的值层在前，罩染色层在后）、它的笔触——肤色笔触之上，若有的话，
是五官，再是线稿。造出来的每一层都是 agent 的，带 `recipe`；
重跑是精确的——这些 op 读的是别的层，从不读自己写的层——重跑得到的像素
逐字节相同。

**四个 op**，各自可以单独使用：

| op | 造出什么 |
|---|---|
| `portraitTone { source, id, names?, above?, regions?, levels?, skinSigma?, hair?, cloth?, faceWeight?, blush?, skinDabs? }` | 绘画区域和它们的色调。`regions` 是区域测量的旋钮（`smooth`、`snapStep`、`snapOut`、`darkLuma`、`backdropLuma`、`clothKeep`、`notch`、`notchFromEars`、`frame`、`bottomProbe`——不认识的会被拒绝）。图层：`<id>-<region>`（最暗一档颜色的纯色层，蒙版就是区域）、`<id>-<region>-t<k>`（其后每档一个剪贴的纯色层）、`<id>-skin-blush`（肤色量出的红度，剪贴到肤色），以及隐藏的 `<id>-<region>-field`（各层所依据的亮度场）和 `<id>-skin-dabs`（肤色可落笔之处，以透明度表示：区域减去五官及其外扩 `skinDabs.margin` px——缺省 7——再减去、在给了 `skinDabs.slope` 时，明暗转得比它（每像素的亮度）更快的地方）。`levels`（各区域的色阶，缺省是人像的那几档）、`skinSigma`、`hair`、`cloth`、`faceWeight`、`blush` 是场与曲线的旋钮。每层的 `recipe` 记下 op 和它量出的曲线（`curve`，每个区域一张——重跑时不带，重跑会重新量） |
| `portraitGlaze { source, id, name?, region?, above?, below?, clipTo?, regions?, levels?, step?, sigma?, range?, glazes?, edge? }` | 一个区域的细部，落成纯色层。照片的三个通道在区域内部被低通——五官**不挖**，区域之间的交界从两侧读、主体自己的外缘从内侧读；`range: 0` 以上是保边的低通（普通低通会把眉毛抹细、把睫毛线抹淡）。亮度变成纯色层 `<id>`（最暗一档，盖住整个区域）和 `<id>-v1…`（每层是它那一档的灰阶，蒙版是场从下一档上来的累计份额——缺省在区域自己的范围里每 `step`（32）一档，除非给了 `levels`）；每个通道相对于亮度的比值变成 `<id>-rm` / `-rs` / `-gm` / …——通道低于它的亮度处是一层正片叠底的纯色层（颜色是最小的比值），高于处是一层滤色的纯色层。明暗 × 比值又是那个平滑过的通道，与 255 的一阶以内。`region` 选 `skin`（缺省）、`hair` 或 `cloth`；`above` 指定位置，或者 `below` 把这些层塞到一个指定层的下面（哪层罩染色层排在最后由区域说了算）；`clipTo` 把它们剪贴到一个图层；`edge` 是画越过区域边缘多远再淡出。每层的 `recipe` 记下档和量出的 `ratios`（重跑时不带比值，重跑会重新量）。来源需要有解析 |
| `portraitFeatures { source, id, name?, above?, features?, ears?, jewellery?, hueTint? }` | 一个图像层：眉毛取自它自己的暗度图，眼睛取自巩膜的上缘、虹膜团块和逐列的睫毛走向，嘴唇取自照片的红度、唇线在逐列亮度极小处，鼻子取自鼻小柱两侧的亮度极小处，耳朵的着色、耳甲和耳轮。`features: { brows?, eyes?, lips?, nose? }` 和 `ears` 选择画什么；`jewellery` 和 `hueTint` 要么给出要么没有。来源需要有解析；解析没找到的五官会被跳过并在日志里点名 |
| `portraitInk { source, ink, id, name?, above?, regions?, keep?, remove?, jaw?, overSkin?, neckline?, color?, opacity?, shadow? }` | 把 `ink` 层的线稿按几何与色块对齐——只读，不写——写成 `<id>`（不透明度 0.56），颌下阴影写成 `<id>-shadow`。移除：主体之外或距其外缘 6 px 以内的墨迹、旧的特征线、`remove` 盒子、深色上衣上的墨迹、紧致的斑点、逆着量出的流向的头发笔画、头发内部的墨迹；保留：`keep` 盒子里的一切（耳朵的轮廓就在边缘上），以及仍然描述色块的线；画出：每条保留的线以同一宽度和色调重描、下颌线从 `jaw.x` 那一列向外追踪成一条曲线、轮廓、领线。`overSkin: false` 让皮肤不落墨（画出来的边上再落线读起来像蒙版的边；这时不再找下颌线，除非 `jaw` 指明了它），`neckline: false` 不勾领线，`jaw: false` 照样追踪下颌线、在它的带里移去原来的笔画，但一条也不画——阴影保留 |
| `portraitDetail { source, id, name?, above?, eyes?, strength?, crease?, band?, liner?, lashes?, corner?, lower?, sclera?, iris?, pupil?, seed?, bake?, force? }` | 手绘肖像·眼睛细部（细部阶段，2026-11-29）：眼睛的细部，一层图像图层，笔画照着 `measurePortraitEye`（`src/paint/portrait-eye.ts`）逐列从照片上量到的东西设计——眼裂与两条睑缘、睫毛带、褶、作为穿过两侧的圆的虹膜、瞳孔、反光、眼角。画的：褶影；睫毛带（睑缘），贴着睑线处深、往上淡；睑线，朝外侧三分之一加粗、略略伸出外眼角（`liner.wing`，以虹膜半径计）；从带子中段长出的两排睫毛——朝内眼角的短而直立，朝外眼角的长而外卷；外眼角的影与内眼角的粉及其泪阜的亮点；下睑的亮边、它下面作为睑的厚度的影、几根下睫毛；虹膜的缘环、有明有暗的放射纤维、领圈、瞳孔、量出来的反光、一点弹光；上睑投在巩膜上的影。每个长度都是虹膜半径的分数；每个不透明度乘以 `strength`（0..1.5）。每个部件是 `false` 或一组旋钮（`lashes: { count, inner, outer, curl, opacity, under }`、`liner: { swell, wing, opacity }`、`iris: { fibres, ring, collarette, pupil, glints, bounce }`……）；`eyes` 选 `"left"`、`"right"` 或两只（缺省）。两个瞳孔一样大：读不到瞳孔的那只眼睛取另一只的瞳孔与虹膜之比，都读不到时取 `pupil`（缺省 0.25）。这一层是作为数据的笔画：`bake: true | "ts"` 经共享笔刷引擎光栅化、只留配方；缺省（或 `bake: "native"`）层保留它的记录（`strokes`，由引擎重放）——带 `bake: "native"` 时文件也是它们的像素，由引擎烘焙；手绘肖像的批次传的就是它。配方保留 op 原样、`seed` 与量到的东西（`measured`：重跑时略去，重跑再量）。来源需要它的解析，且两只眼睛都在里面 |

罩染之上，笔触层取 `palette: { from: source, bands }`——照片自己的色调，
在落笔处量，档分得细；色调层之上取 `palette: { curve: "<id>-<region>" }`——
色调层记录下的曲线——笔触用的正是它们之下的颜色。肤色的笔触另带
`toneBelow: 150` 和 `skin-dabs` 区域。

### 版本 13 —— 图层笔画（绘画引擎 v2，笔画即数据）

图像图层可携带 `strokes`：图层像素所光栅化的笔刷笔画列表。每条记录是
`{ brush: { ...绘画引擎笔刷规格... }, points: [{ x, y, pressure?,
tiltX?, tiltY?, rotation?, wheel?, timeMs? }], seed }` —— 与原生引擎
`strokePath` v2 op 的入参同形（`brush` 对象 = 完整绘画规格：size/硬度/
间距/流量/不透明度/形状动态/散布/纹理/双重笔刷/颜色动态/传递/笔姿势/
平滑/湿边/喷枪，部分对象按默认补全；裸点默认为鼠标：pressure 1、无倾斜）。
自 2026-12-07 起编辑器把笔的姿态照笔报的值写进点里——`tiltX`/`tiltY` 取
−90..90、`rotation` 取 0..360、`wheel` 取 0..1，处在静止值的轴不写——手画的
笔画重放时带着它的倾斜；鼠标与触摸的点照旧只有 `x, y, pressure`，其中
pressure 为 1。`timeMs` 是这个点在笔画上的时间，单位毫秒；没有它的点读作
在前一个点之后 16 毫秒，引擎的实时入口与它的各 op 入口读法相同（自
2026-12-07 起——实时入口原先读作 0，开着 One-Euro、喷枪堆积或速度间距时，
不带时间的笔画画出来的一笔与它的记录重放出来的不是同一笔）。
抖动是 `(seed, dab 序号, stream)` 的纯哈希，因此一条记录在任何分块下都逐位
重放——即需求第 36–38 条（agent 用人手的通道作画；人手笔画逐位重放）。
使用该字段的文件声明 `version: 13`。

- **引擎分家（D1/D2）**：笔刷规格只经原生引擎渲染（`engine-rs/src/paint/`
  ——coverage-with-cap 墨水模型、实测 PS 笔尖轮廓）。TS 无头路径现在会
  转发（field-knight P0.2）：`applyOps` 把带 `brush` 的 op 交给 `compo-rs
  paint-stroke`——与原生 `apply` 路径同一个 v2 核心
  （`paint_v2::stroke_v2_execute`），像素与原生路径逐字节一致，
  `record: true` 把笔画镜像进层的 `strokes`。没有引擎二进制时，报错文案
  自带构建一行命令（`cd engine-rs && cargo build --release`）；
  legacy `tool:` 家族的密度语义原样不动。一层的整份记录经 `compo-rs
  paint-strokes` 重放：同一个核心，一个进程，PNG 只解码、编码一次；合成时
  每一块的落笔前像素直接读图层自身，不再每笔克隆整个表面（1424×1796 上
  51000 笔的重放从 118 秒降到 7 秒，文件不变）。
- **Op 面**：`strokePath { id, brush, points, seed?, record?,
  symmetry? }` 经引擎作画，`record: true` 时把执行过的笔画（brush + points +
  解析出的 seed）追加进图层的 `strokes`。`setStrokes { id, strokes | null }`
  （切片 2）整块替换列表。
- **绘画对称（T13）**：op（以及笔画记录）可携带
  `symmetry: { mode: "vertical" | "horizontal" | "dual" | "diagonal",
  center: [x, y]（与 points 同帧）, rotation?: 度数 }` —— 引擎把笔画与其
  反射 pass 在同一个不透明度上限下联合合成（`composite_union_many`），轴上
  重叠的 dab 不加深。带对称作画的记录会携带该字段（缺了它重放只画一侧）。
  径向/曼陀罗模式为 DEFERRED 自建项，按名拒绝。
- **一笔作画时的条件（v27，zlib 选区 v29，画布纹理 v30）**：记录可带 `lockAlpha: true` 与 `selection: { w, h, enc, data }`——它被裁切到的图层局部选区平面，`w`×`h` 个字节、0..255，`data` 是该平面按 `enc` 编码后的 base64。`delta1` 逐行进行：每行的头是这一行长度的 LEB128 变长整数，`0` 表示与上一行相同（第一行的上一行是零）；行体是这一行的第一个值，随后是依次给出这一行 `w − 1` 个差值的记号——`0x00, 变长整数 k` 表示 `k` 个零差值；`c`（1..127）后跟 `c` 个锯齿变长整数，表示依次的 `c` 个差值。这些字节超过 262,144 时，编码器改写 `enc: "zlib"`，它是同一平面的 zlib 流；带着这种记录的文档需要 v29。zlib 流长于 262,144 字节与平面八分之一两者中较大者的平面不被携带（`src/paint/stroke-context.ts` 与 `engine-rs/src/paint/stroke_context.rs` 是两个编码器；这样的笔画编辑器用旧笔刷画）。读取器在平面的 `w`×`h` 之内解压这条流，解出来是别的尺寸的一律拒绝。调用方没有给条件时，重放从记录里读（`compo-rs paint-strokes`、wasm 外壳的一笔式入口）；`strokePath` 自己的 `selection` 矩形与图层的 `lockAlpha` 会随记录写下。锁定下橡皮不减透明度——参考引擎的规则。读到不认识的 `enc`，按名字拒绝这条记录。
- **蒙版笔画的记录（v28）**：带 `target: "mask"` 的引擎记录画的是图层蒙版，不是图层的像素。它的点在蒙版栅格自己的空间里——画布尺寸的蒙版就是文档空间；原生尺寸的蒙版走图层变换，和像素笔画一样。它的画笔是灰的（颜色的亮度），橡皮是一支黑笔：蒙版是一张不透明的灰度平面（取其 RGB 的亮度；透明度从不被读），引擎在锁定透明像素下画它，所以平面始终不透明。混色笔不是蒙版工具：蒙版笔画的画笔带 `mixer.enabled` 时，按普通画笔画，记录里写 `mixer.enabled: false`。这样的记录走修订、编辑器的日志，以及（3.16 起）图层的 `strokes` 清单（与像素笔画并列）：`setStrokes` 与 `addStrokes` 按目标分别栅格化图层的像素与蒙版（`setStrokes` 含蒙版记录时先将蒙版重置为全白，`addStrokes` 增量重放到现有蒙版上），`strokePath { brush, target: "mask", record: true }` 将蒙版笔画记入 `layer.strokes`。独立重放是 `compo-rs paint-strokes <mask.png> <records.json> --mask`：每条记录都必须写 `target: "mask"`，不带这个开关则一条都不许——记录绝不因为沉默而落到另一张栅格上。带 `brush` 的 `strokePath` 从 v28 起接受 `target: "mask"`：它画图层的蒙版——图层没有蒙版时先建一张全白、画布尺寸的——用的是画笔颜色的亮度（`erase: true` 是黑），图层的像素不动（仅在 `record: true` 写下记录时把文档带到 28）。带着这种记录的修订或图层 `strokes` 清单把文档带到 28：在它之前的读取器会把这一笔画到图层的像素上。
- **画布纹理通道（T17 切片 2，自建；v30 起可随记录保存）**：op 可携带 `grain:
  { style: "noise"|"canvas"|"paper"|"dots", size?, seed?, depth }` —— `depth`（0..1）必填，`size` 是图案块的边长（像素，默认 128），`seed` 默认为 1。引擎把它并进笔画的门：每个像素按它在图层自己的像素平面里的位置，让这一笔沉积的墨乘上 `1 − depth + depth × 图案`。所以只有墨带纹理——是落墨更少而非墨色更浅——墨底下的栅格不动；橡皮按同一个系数擦除，蒙版笔画把纹理显示成亮度，有选区时两个门相乘。逐笔画、确定性、可回放。`record: true` 把 `grain` 写在图层笔画记录的顶层（与 `brush` 并列）；带着它的记录把文档带到 v30——在它之前的读取器会把这一笔画成没有纹理的样子——重放（`compo-rs paint-strokes`、wasm 外壳的一笔式入口）按 op 给的样子从记录里读它。它的形状由两个校验器检查（`grainProblem`、`grain_shape_problem`）。wasm 会话直绘在 op 层接受同一字段。

## Op 一览

`compo apply` / MCP `compo_apply` 接受一个有序的 ops JSON 数组。每个 op 都先过守卫——锁定的图层，或者是（或可能是）owner 的图层，遇到整体改写时，不带 `force: true` 的 op 会被拒绝（见上文「来源」一节）。表格说 op 做什么；守卫说它什么时候得先问一声：

| op | 作用 |
|----|------|
| `addLayer { layer, imageSource? | imageFile?, above? }` | 插入图层；`imageSource` 导入外部文件为 `images/<id>.<ext>`，`imageFile` 引用项目内已有像素。`.gif` 源解码为帧 PNG + `animation` 块（v7）。`layer.kind: "solid"` 配 `solid.color` 插入一个纯色图层——没有文件；文档升到 v25 |
| `updateLayer { id, patch }` | 修补图层属性（永不改 `imageFile`——像素经导入/替换类 op 变更；永不改 `animation`——时间轴经 setLayerAnimation 变更）。值为 `null` 表示清除该可选字段——`clipTo: null` 解除剪贴 |
| `removeLayer { id }` · `reorderLayer { id, above? }` | 删除 · 移动（`above: null` = 置底）。`removeLayer` 删的是这个图层——是文件夹时连同它下面任意深度的所有图层，逐个过守卫。两者只整理自己改动到的剪贴：移进剪贴栈的图层并入它，基底被删、或操作后不再成立的剪贴被解除——操作前就已不在基底之上的剪贴保持原样 |
| `setMask { id, file? | source? | fill? | region?, enabled? }` | 挂载光栅蒙版。`region: {x,y,w,h}` 从文档空间矩形生成——把粗略的语义框（如视觉模型说"头在这"）桥接成精确蒙版：`snap: true` 只保留矩形内图层 alpha > 60 的像素，`invert: true` 反转为"擦除该区域"，`contract: n` 先把矩形内缩 n 像素（收杂边）。`subject: { model?, threshold?, feather?, mode? }`——PS 选择主体（会话式）：u2net 族 ML 抠图（onnxruntime-node，与编辑器的 选择主体、`probe --subject` 同一引擎）成为图层的显示蒙版（白 = 显示）；`model` 选模型 id；`threshold` 0..1 二值化边缘；`feather` 0..60 px 软化；`mode` `add`/`subtract` 把抠图折进图层现有蒙版（并集 / 挖除——需已有蒙版且尺寸一致）；`invert` 与其余源一样翻转；深色图层拒绝 |
| `setMask { id, keyColor?, keyTolerance? / colorRange?, enabled? }` | 两个基于图层自身像素的色彩键控蒙版构建器。`keyColor: [r,g,b]` + `keyTolerance`（切比雪夫，默认 40）即 F4 魔棒——被键出的像素隐藏，`invert: true` 反转为抠出主体（硬边）。`colorRange: { color?, sampleAt?, fuzziness? }` 即 PS 选择 > 色彩范围——到采样色（显式 `color`，或从图层 `sampleAt {x,y}` 图层局部坐标取样）的归一化 RGB 距离，带内完全显现、线性衰减到两倍带处隐藏（编辑器内核的精确衰减，共享同一函数）；顶层 `invert` 反转软选区。每次调用恰好一种来源 |
| `setMask { id, luminosity?, enabled? }` | 亮度蒙版（⌘⌥2 语义）：图层自身亮度即显现强度——`black`（0..250，默认 0）与 `white`（5..255，默认 255）界定显现带，`feather`（亮度单位，默认 0）软化两边；顶层 `invert` 反转软蒙版。每次调用恰好一种来源 |
| `setMask { id, faceParse?, enabled? }` | 从人脸解析得到语义蒙版：某一图层的 `faceParse` 标签图里点名的类别成为显现区域——解析器 19 个标签的名字（`background`、`skin`、`lBrow`、`rBrow`、`lEye`、`rEye`、`glasses`、`lEar`、`rEar`、`earRing`、`nose`、`uLip`、`lLip`、`neck`、`necklace`、`cloth`、`hair`、`hat`——左右按画面的左右；在标签图上量过：12 是上唇、13 是下唇、14 是脖子、16 是衣服），并集 `lips`（两片唇）和 `mouth`（整个嘴部：口腔内部加两片唇；`mouthInside` 单指标签 11），`earL`、`browR` 这类先写左右的拼法，和/或原始标签数字。`from` 指明被解析的图层（默认就是挂蒙版的图层本身）；目标是别的图层时，蒙版落在它自己的蒙版空间里，经文档空间重采样（没有像素的图层得到画布尺寸的蒙版）。照片图层必须先有解析结果（`faceParse { id }`） |
| `refineMask { id, expand?, smooth?, shiftEdge?, contrast?, feather?, guided?, snap?, invert? }` | 原地精修图层蒙版——用的是编辑器自己的内核，所以「选择并遮住」、选择 › 修改、选择 › 羽化与这个 op 逐位一致。起点是图层的蒙版，没有蒙版时是它自身的透明区域（蒙版随之建立）。顺序固定：`expand`（正扩展 / 负收缩，以 128 为阈值的二值形态学）→ 「选择并遮住」链 `smooth`（开 + 闭的半径）· `shiftEdge`（±像素，保留软值）· `contrast`（S 曲线增益）→ `feather`（像素，三遍盒式模糊 ≈ 高斯）→ `guided { radius, edgeThreshold? }`（边缘感知羽化：边界变软，只有跨过 Sobel 亮度阈值（默认 120）以上的图像边缘处除外）→ `snap { radius, edgeThreshold? }`（磁性吸附：在半径之内，轮廓移到它够得着的图像边缘上——过头的被拉回，不足的长出去，够不着边缘的地方不动；移动过的地方边缘变硬，所以要先吸附后羽化）→ `invert`。`guided` 与 `snap` 读图层自身的像素，图层有旋转时拒绝执行。Rust 引擎逐像素镜像了这个 op（`scripts/rust-refine-mask-parity.mjs`）；`guided` / `snap` 它按 1:1 读图层，图层与蒙版尺寸不同时拒绝，而 TS 引擎在这里重采样 |
| `clearMask { id }` | 去掉蒙版 |
| `addMark { mark: { rect, text, layerId? } }` | agent 留下的审阅标记：文档空间的矩形 `[x, y, w, h]` 加一句话——画在编辑器的画布上，并列在它的「审阅标记」面板里（见“修正与审阅标记”） |
| `resolveMark { id, note? }` | 回答一条标记，不管是谁写的，并记下做了什么 |
| `removeMark { id }` | 删除 agent 自己的标记；owner 的话用 `resolveMark` 回答，agent 从不删除 |
| `setLayerStyle { id, file, style, blend? }` | 把 Photoshop 样式库（`.asl`——Styles 面板 Export Styles 的格式）里的一个样式套到像素图层上：样式的效果经 PSD 导入同一条语料验证过的映射路径进入 compo 自己的效果词汇（图案叠加把库自带的图案像素落盘为 `images/<id>.style-pattern-N.png`，与 PSD 图案一样在资产处翻转行序）。`style` 可以是零基索引、库名原文、或显示名（PS `key=name` 条目里 `=` 之后的部分）。`blend: "apply"` 表示连样式的混合模式/不透明度/填充不透明度一起接管（库里有才生效；默认 `keep`）。`compo asl <file>` 列出库内容 |
| `exportStyles { file, layers? }` | 往返的写半边：图层效果 → Photoshop 可加载的 `.asl`，写到 `file`（文件系统路径，与 setLayerStyle 的读取约定对称）。`layers` 指定哪些图层的效果成为样式（名 = 样式名，id = 样式 id）；缺省为清单顺序上所有带效果的像素图层。图案叠加把引用的项目 PNG 像素嵌入库的图案区（确定性 `cpt-<hash>` id；行序翻回文件顺序；16-bit 图案拒绝——图案按 8-bit 导出）。只有启用中的效果参与导出——样式即图层所现。以 Adobe 原版 Abstract Styles.asl 的写→读往返加上全词汇逐字段对拍验证 |
| `contentAwareScale { id, width, height }` | 接缝雕刻（Avidan–Shamir）烘焙进图层 PNG：竖直接缝承担宽度变化、水平接缝承担高度；能量 = 亮度 + alpha 的双梯度，抠图主体与亮度边缘同样受保护。低能量接缝被删除（缩）或按邻均值复制（放，每轴至多 2×）；摆放比例重置——transform.width/height 变为新尺寸、x/y 不变。图层旋转必须为 0；拒绝深图层。agent 优先（编辑器的变换 UI 仍是等比缩放） |
| `contentAwareMove { id, region {x,y,w,h}, to {x,y}, seed? }` | PS 的内容识别移动烘焙进图层 PNG：区域像素粘贴到 `to`（在栅格边缘裁剪），源洞经多尺度 PatchMatch 引擎从周围内容识别填充——填充先于粘贴，永不采样被移动的对象。`seed` 让填充确定性（默认 7）。图层像素坐标；transform 不动。同 warp 的守卫；agent 优先 |
| `cleanMatte { id, radius?, minSaturation?, maxLuminance? }` | 像素级蒙版清理（烘焙进图层 PNG）：清除"亮度低于 `maxLuminance`（默认 0.45）且饱和度低于 `minSaturation`"的暗部半透明像素（地面阴影残影），淡色辉光衰减圈不受影响；其余杂边像素从 `radius` 内最近不透明像素取色（PS 去杂边）。像素画实测主体零损失（ML 抠图会切掉 2%）；亮度门来自实战教训——无此门的第一版啃掉了金色法阵的外圈光环 |
| `frequencySeparate { id, radius }` | PS 频率分离：图层在同一栈位拆成两层——低频（`radius` 盒模糊，保留原 id，名字 + " 低频"）与其上的高频（`<id>-high`，名字 + " 高频"，`blendMode: linear-light`），原始 alpha 两层都带。`high = (orig − low)/2 + 128`，线性光为 `d + 2s − 1`，两层按构造重建原图至 ±1/255——在低频上修色彩光影，高频上的纹理不动。radius 0.5..250 px。仅普通 Normal 混合像素图层（先合并）；拒绝深色图层 |
| `applyImage { id, source: {layerId, channel?}, blendMode?, opacity?, invert? }` | PS 应用图像（v1，**agent-only**）：源图层的通道经灰度混合模式混入本图层蒙版（无蒙版时先创建——首个来源单独落下）。通道：`luminosity`（0.2126/0.7152/0.0722）、`red`/`green`/`blue`、`alpha`；源 PNG 须与目标像素尺寸一致。`blendMode` 取灰度集 `normal·multiply·screen·add·subtract·darker·lighter·difference·overlay·hard-light·soft-light`（默认 multiply）；`opacity` 向来源混合；`invert` 先反转通道 |
| `calculations { id, source1: {layerId, channel?}, source2: {layerId, channel?}, blendMode?, opacity?, invert1?, invert2? }` | PS 计算（v1，**agent-only**）：两个来源通道经灰度模式混合成本图层蒙版（无蒙版时先创建——source1 单独落下、source2 混上去）。通道/模式/尺寸规则同 applyImage；`invert1`/`invert2` 先各自反转 |
| `puppetWarp { id, pins: [{src, dst}], mode?, density?, expansion? }` | PS 操控变形（**agent-only v1**）：ARAP 网格变形烘焙进图层 PNG。图钉为文档空间（src = 放置处，dst = 移动后）；网格跟随图层不透明剪影；`mode` rigid/normal/distort（PS 三种，默认 normal）；`density` fewer/normal/more（网格间距）；`expansion` 在不透明区域外生长/收缩网格（px，默认 2）。结果烘焙——变形网格外的旧像素透出透明；transform 不动；图层须无旋转；拒绝深色图层；仅普通 Normal 混合像素图层。`puppetWarp` 元数据骑在图层上（加法字段）。至多 64 个图钉 |
| `warp { id, corners }` | 四角自由扭曲（PS Ctrl 拖拽变换框角点），烘焙进图层 PNG：凸四边形 = 精确透视，翻折 = 沿 TL-BR 对角线的两三角形。transform 移到扭曲后形状的整像素包围盒；图层旋转必须为 0，深层图层拒绝。引擎即编辑器 DistortWarp 移植 |
| `heal { id, region, mode?, seed? }` | 内容感知填充（烘焙进图层 PNG）——编辑器修复画笔的同一套引擎，可供 agent 驱动：`content-aware`（默认）用多尺度 PatchMatch 从周围纹理重建空洞，`texture` 从空洞自身边缘平滑填充，`proximity` 拷贝环匹配最佳的邻近图块。区域周围没有任何不透明像素时抛错（那种场景该用擦除而不是修复） |
| `importImage { as, source? | fill? }` | 一次备好像素存于 `images/<as>.<ext>`，供多图层共享；重复导入即覆盖 |
| `definePattern { id, file?, rect? }` | PS 编辑›定义图案：`rect`（图层像素坐标——图案瓦片取图层自身内容，与文档摆放无关）内的像素烘成项目 PNG，图案图章/图案叠加/填充按路径引用。透明像素保留（RGBA）。rect 缺省为图层不透明包围盒（alpha > 12）；file 缺省 `images/<id>.pattern-N.png`（N 按该图层已有图案计数）。深色图层拒绝——图案为 8-bit |
| `replaceImage { id, source? | fill? }` | 原位换某图层的像素——id、变换、蒙版、混合设置全保留；文件被覆盖，所有共享它的图层一并更新 |
| `setLayerAnimation { id, animation | null }` | v7 GIF 时间轴整块替换（重定时/删帧/复制都是数组编辑）；重新同步 `imageFile` 到新首帧，`null` 剥离时间轴 |
| `setTimeline { timeline \| null }` | v12 文档时间线（无中生有时间维）：`{ fps 1..120, frameCount 1..1024, loopCount 0..65535 }` 整块替换；`null` 剥离。GIF/APNG 渲染关键帧树的 `frameCount` 帧；静帧摆帧 0 |
| `setKeyframes { id, keyframes \| null }` | v12 图像图层的关键帧姿态（要求 `doc.timeline`）：严格升序 `t` 0..1、逐属性向前继承、缓动作用于到达段、`along` 骑行已保存的文档路径；`null` 剥离 |
| `setSwatches { swatches \| null }` | v12 命名色板（无中生有色板）：`{ name, colors: ["#rgb"\|"#rrggbb"] }` 整块替换；`null` 剥离 |
| `setPerspective { perspective \| null }` | 透视助手（T13，加法字段）：`{ mode: "one"\|"two"\|"three", horizon, vanishingPoints: [{x, y} × 1\|2\|3] }` 整块替换（三点透视第三点可离地平线=天点/地点；坐标 ±1e6 内有限值）；`null` 剥离——绘画辅助，绝不渲染；编辑器透视吸附在采集时把笔迹投影到其射线上 |
| `paintBucket { id, at, color?, tolerance?, contiguous?, gapClose?, expand? }` | 油漆桶 (T14)：在 `at`（文档 px）洪水填充，走 `src/paint/bucket.ts`——与编辑器工具同一条数学；`tolerance` 0..1 Chebyshev 带魔棒软尾（默认 32/255），`contiguous` true 只填连成一片的区域，`gapClose` r 可跨 ≤2r 缺口（对匹配图形态学闭运算后再与原匹配相交），`expand` 向外扩张；取样图层自身像素；不带 `color` = 用种子同色做无变化填充（扩展仍生效） |
| `erasePathAt { pathId, at, radius }` | 按交点擦除 (T16 切片 2)：在圆（`at` 文档 px，`radius` px）处分割存储路径的子路径——圆内锚点丢弃，存活段（≥2 锚点）各自成子路径；全被擦除则删除整条路径；未命中 = 无变化 no-op。编辑器路径面板按钮武装一次画布点击（半径 = 画笔大小一半） |
| `paintPowerStroke { id, points?, pathId?, size?, color?, opacity? }` | PowerStroke 逐节点宽度 (T16，加法字段)：经内联 `points`（逐点 `width` = px 直径）或存储 `pathId` 的锚点（缺宽取 `size`，默认 8）画变宽缎带——编辑器描边路径 PowerStroke 模式走同一 `powerStrokeCoverage`；`opacity` 0..1 over 合成 |
| `lassoFill { id, points, color? }` | 套索一手势填充 (T14)：把文档空间多边形栅格化（偶奇填充，`pathfill.ts` 内核）并填色——编辑器的套索填充手势走同一栅格化+填色 |
| `toneBands { source, id, name?, above?, mask?, levels?, bands?, blur?, clip? }` | 色调分带 (v25)：量出来源图层的亮度→颜色曲线，写成纯色图层。`mask: { layer, channel? }` 把读取限定在某一层的蒙版或透明度内（缺省：整个画布）；`bands`（2..12，缺省 5）或显式 `levels`（升序的亮度色阶，0..255）；`blur`（px，缺省 4）是读色调时经过的低通。图层落在 `above` 或来源之上：底色层铺最暗一档的颜色、盖住整个区域，其后每个色阶一层剪贴层（`clip: false` 则不剪贴），各自由下一档起始的斜坡作蒙版——色阶之间画面从一档实测颜色渐变到下一档。色阶取等人口分位点，且任意两档相距不小于 6 个亮度级，所以色调比要的少的区域产出的图层更少（只有一档 = 只有底色层）；量到的颜色与上一档相同的色阶同样让出（平色背景会在不止一个亮度上量到它自己的颜色）。每层带自己的 `recipe`；文件是 `images/<id>.mask.png` 与 `images/<id>-t<k>.mask.png` |
| `fieldStrokes { source, id, name?, above?, mask?, radius?, spacing?, length?, width?, opacity?, hardness?, step?, minCoherence?, erode?, taper?, jitter?, shift?, palette?, seed?, bake?, toneBelow? }` | 顺着方向场铺笔触：来源亮度的结构张量在 `radius`（缺省 6）内取平均，只在区域自身的像素上测（`mask` 的给法同 `toneBands`；不给时 = 来源的不透明像素，否则整个画布）。种子间距 `spacing` px（缺省 4），各沿流场追踪 `length` px（缺省 12..30），成为宽 `width`（缺省 1..2）、不透明度 `opacity`（缺省 0.35..0.65）的笔画；每笔取沿自己路径的平均亮度最接近的色阶的颜色（`palette`：量法同 `toneBands`，`bands` 或 `levels` 经 `blur`，或直接给 `colors`；或者给 `curve`，指明一个由 `toneBands` 或 `portraitTone` 造出的层，取它记录下的曲线作色板——笔触由此用的正是它们之下的颜色）。`jitter` 让每笔的颜色略有变化，`shift` 是取相邻一档的概率，`minCoherence`（缺省 0.1）是笔画不再信任方向场的可信度，`taper` 让两端变淡，`erode` 让种子避开区域边缘，`toneBelow` 让种子避开褶皱的暗处。同一个 `seed`，同一份规划。图层落在 `above` 或来源之上：缺省写成 `strokes`、由原生引擎重放（至多 10000 条）；或烘焙——没有上限，并带一份 `recipe`（见「顺着方向场铺笔触」）：`bake: 'native'` 让绘画引擎一趟把规划自己的记录栅格化，写出的就是记录重放的文件，逐字节相同；`bake: true` / `'ts'` 由共享的 TS 笔刷引擎栅格化，是另一个光栅器，为 2026-11-28 之前记下的配方保留。Rust 引擎镜像了这个 op——记录与 `bake: 'native'`，文件逐字节相同（`scripts/rust-field-strokes-parity.mjs`）；它拒绝 `bake: true` / `'ts'`，也拒绝合成器会先改动过的来源、`palette.from` 或蒙版面（变换、不透明度、蒙版、效果……），并指出走 TS 的 CLI。`palette.bands` 至少为 1；`palette.levels` 是非空的有限亮度列表 |
| `portraitTone { source, id, names?, above?, regions?, levels?, skinSigma?, hair?, cloth?, faceWeight?, blush?, skinDabs? }` | 手绘肖像·色调：三个绘画区域——肤色、头发、上衣——对着照片量出来（人脸解析的类别形状，平滑、补洞，边界移到照片的亮度台阶上并沿轨道平滑），各自的明暗作为色调曲线落成平涂色层：区域之上一个底色纯色层，其后每档一个剪贴的纯色层，以及肤色的红晕（量出的红度）。隐藏的 `<id>-<region>-field` 层留住笔触层要读的亮度场；`<id>-skin-dabs` 留住肤色可落笔之处（区域减去五官及其外扩 7 px，以透明度表示）。`regions` 是区域测量的旋钮，`levels` 是各区域的色阶；不认识的键会被拒绝。来源需要有解析。每层带 `recipe`（见「手绘肖像」） |
| `portraitGlaze { source, id, name?, region?, above?, below?, clipTo?, regions?, levels?, step?, sigma?, range?, glazes?, edge? }` | 手绘肖像·罩染（2026-11-29）：一个区域的细部，落成纯色层——照片的三个通道在区域内部被低通，五官不挖（`range: 0` 以上保边）；亮度是灰阶纯色层 `<id>`、`<id>-v1…`，蒙版是场在相邻两档之间的累计份额（每 `step`（32）一档）；每个通道相对于亮度的比值是正片叠底的纯色层 `<id>-<c>m`（低于 1）和滤色的纯色层 `<id>-<c>s`（高于 1）；`below` 把它们塞到一个指定层的下面，`edge` 是越过区域边缘多远。配方记下档和量出的 `ratios`（重跑时不带）。`region` 选 skin（缺省）、hair 或 cloth；来源需要有解析 |
| `portraitFeatures { source, id, name?, above?, features?, ears?, jewellery?, hueTint? }` | 手绘肖像·五官：在一个图像层上画出在照片上量出的眉、眼、唇、鼻——眉毛自己的暗度图、巩膜之上的眼睑、虹膜团块和逐列的睫毛走向、嘴唇的红度与亮度极小处的唇线、亮度极小处的鼻孔——以及耳朵的着色、耳甲和耳轮。`features: { brows?, eyes?, lips?, nose? }` 和 `ears` 选择画什么；`jewellery`（`stones`、`dangles`、`chain`）和 `hueTint`（一个盒子）是从照片上目测读出的点——要么给出，要么没有。来源需要有解析 |
| `portraitInk { source, ink, id, name?, above?, regions?, keep?, remove?, jaw?, overSkin?, neckline?, color?, opacity?, shadow? }` | 手绘肖像·线稿：把 `ink` 层的线稿——只读，不写——按几何与色块对齐，写成 `<id>`（不透明度 `opacity`，缺省 0.56），颌下阴影写成 `<id>-shadow`。`keep` 盒子保护任何规则都不能移除的墨迹（耳朵的轮廓就在主体边缘上）；`remove` 盒子丢掉被色块取代的形状；`jaw` 指明盒子，以及从哪一列向外追踪下颌线。来源需要有解析 |
| `portraitDetail { source, id, name?, above?, eyes?, strength?, crease?, band?, liner?, lashes?, corner?, lower?, sclera?, iris?, pupil?, seed?, bake?, force? }` | 手绘肖像·眼睛细部（细部阶段，2026-11-29）：眼睛的细部，一层图像图层，笔画照着 `measurePortraitEye`（`src/paint/portrait-eye.ts`）逐列从照片上量到的东西设计——眼裂与两条睑缘、睫毛带、褶、作为穿过两侧的圆的虹膜、瞳孔、反光、眼角。画的：褶影；睫毛带（睑缘），贴着睑线处深、往上淡；睑线，朝外侧三分之一加粗、略略伸出外眼角（`liner.wing`，以虹膜半径计）；从带子中段长出的两排睫毛——朝内眼角的短而直立，朝外眼角的长而外卷；外眼角的影与内眼角的粉及其泪阜的亮点；下睑的亮边、它下面作为睑的厚度的影、几根下睫毛；虹膜的缘环、有明有暗的放射纤维、领圈、瞳孔、量出来的反光、一点弹光；上睑投在巩膜上的影。每个长度都是虹膜半径的分数；每个不透明度乘以 `strength`（0..1.5）。每个部件是 `false` 或一组旋钮（`lashes: { count, inner, outer, curl, opacity, under }`、`liner: { swell, wing, opacity }`、`iris: { fibres, ring, collarette, pupil, glints, bounce }`……）；`eyes` 选 `"left"`、`"right"` 或两只（缺省）。两个瞳孔一样大：读不到瞳孔的那只眼睛取另一只的瞳孔与虹膜之比，都读不到时取 `pupil`（缺省 0.25）。这一层是作为数据的笔画：`bake: true | "ts"` 经共享笔刷引擎光栅化、只留配方；缺省（或 `bake: "native"`）层保留它的记录（`strokes`，由引擎重放）——带 `bake: "native"` 时文件也是它们的像素，由引擎烘焙；手绘肖像的批次传的就是它。配方保留 op 原样、`seed` 与量到的东西（`measured`：重跑时略去，重跑再量）。来源需要它的解析，且两只眼睛都在里面 |
| `paletteApply { id, swatch, index, target }` | v12 把色板颜色盖到 `shape.color` / `shape.stroke.color` / `text.color`（拷贝而非活引用——改色板后需重新盖章） |
| `alignLayers { ids, to, edge }` | 把变换框对齐到画布或组并集的边/中心（left/hcenter/right/top/vcenter/bottom）；边界来自变换框或 PNG 头自然尺寸；x/y 落整数 |
| `distributeLayers { ids, axis }` | 两极之间中心等距分布（≥3 图层；两极不动） |
| `faceOutline { id, into, w?, h?, guides? }` | 大师工作流 L1——线稿层：拟合表 + 五官形状 + 装饰以双墨重（浅构造线、深实测轮廓）画在照片自身纸色上，写入 `into` 的栅格。叠照片 ~0.55 不透明度即几何闸门：线贴住照片边缘 = 上色的绿灯。消费与渲染器同一套表（几何单一来源——线稿不可能与上色矛盾） |
| `faceParse { id, modelRoot?, rect? }` | 人脸解析标签图（Genesis 脸部线，可选——存在时同时供给 `faceFit` 的逐侧眉形（v21））：在图层照片上跑 19 类 BiSeNet-R18（`models/face-parse-r18.onnx`，CPU ~120ms，每次拟合一次）——或者只跑它的 `rect` `[x0, y0, w, h]`：不管图层多大，模型看到的都是一张 512² 的图，主体把它填满时解析得更干净（存下的标签图仍覆盖整个图层，框外是背景）——把**语义区域**——皮肤 / 逐侧耳 / 眉 / 眼 / 鼻 / 唇 / 发 / 颈 / 衣——以 RLE 对存为层的 `faceParse`（v20）。模型缺失时错误信息带获取命令。输出零照片像素 |
| `faceFit { id, modelRoot? }` | 面部密集读取 + 拟合（Genesis 脸部线）：抠图（u2net）、掩码低通场、调色板（肤/发亮度百分位，外加实测的发冠高光档）、光落点网格（对自家渲染器两阶段阻尼拟合）、几何（有原生 CLI 时 YuNet 行，否则纯 TS 回退）、以及实测轮廓表（v15：`outline` / `hairHalf` / `hairDens` / `earBand` / `paper`；v17 加 `outlineL` / `outlineR` / `hairlineCols`；v18 加 `hairHalfL` / `hairHalfR`——头顶倾斜；v19 加 `earBands`（逐侧耳窗 + 实测耳环）；v22 加 `earBands.poke`（实测可见耳外凸量——渲染把耳窗切割钳到它）——这个人的几何，而非规范模板）→ 存为层的 `faceFit`（v19）。输出零照片像素 |
| `faceRender { id, into, w?, h? }` | 把拟合脸渲染进 `into` 的光栅——解析管线（renderHead）× 拟合参数；画面完全由管线生成 |
| `planStrokes { id, into, seed?, hairStrands?, hairLocks?, flyaways?, glints? }` | 从 `id` 的 faceFit 规划面部细节笔画——发丝（场采样色、轮廓钳位；`hairLocks` 在其上叠加发缕组：每缕一色、每缕 3-5 根、部分中途分叉）、飞丝、眉、睫毛簇、虹膜、唇部高光、发丝反光条（沿发流方向的长条亮笔触——场亮带里取样，各向异性反光即数据）——追加进 `into` 的 strokes，并经原生 v2 核心物化。同种子 = 同计划 |
| `faceDetail { id, into, regions?, scale? }` | 局部高精度重绘：以 `scale`×（默认 3）重渲染整帧，把指定区域盒平均回写 `into` 的光栅——区域 `eyeL eyeR earL earR mouth nose`（默认全部六个），区域外一字不动。fit 的宽高比必须与目标栅格一致（scaleFit 是等比缩放，不重新构图） |
| `convStrokes { id, strokes: [{tool, points, size, strength}] }` | v16 卷积即数据：把记录追加进图层的 `conv` 并按列表顺序经共享 TS 内核立即物化（blur/smudge/warp/dodge/burn/sponge；涂抹的色彩缓冲逐 dab 传递）——图层 PNG 就是列表的光栅化。适用绘制目标规则（锁定/旋转拒绝） |
| `softenBoundary { id, from?, size?, strength? }` | 规划沿 faceFit 实测轮廓边行走的小模糊记录（v15 表——脸轮廓 + 发幕），按 convStrokes 语义应用；`from` 指定 fit 图层（默认 `id` 自身）。人脸线的软焦 pass，以数据持久化 |
| `paintProcedural { id, kind, seed?, scale?, … }` | 程序化素材绘制（无中生有）：grain / clouds / checker / stripes / dots / glow 画入图层（或 rect），`blend: 'paint'（source-over，默认）| 'replace'`，`alpha: 'preserve'（默认——pass 以层自身 alpha 为蒙版；field-knight P0.3）| 'overwrite'（整个矩形）`；数学无超越函数，双引擎位级一致 |
| `faceTemplate { x, y, w, h, turn?, lightDeg?, mode?, name? }` | 实测轮廓脸部构造模板（无中生有北极星①）：剪影为过实测锚点的 Catmull-Rom 样条——发际拱形发量掠过脸侧（盒子=头顶→下巴，脸=0.80h），五官线按实测比例（眉 30% / 眼 43% / 鼻 74% / 嘴 82% 脸高），五眼定位，按 `lightDeg` 受光的 Asaro 块面；绘制新的 `images/face-N.png` 图层；确定性。`mode: 'render'` 改为输出明暗头（单光源明暗，阶段②）：解析高度场 → 按 `lightDeg`/`elev` 做 Lambert，`ambient`/`contrast` 可调，分区上色（肤/发/眉/眼/唇，阶段②.5） |
| `strokePath { id, tool, points?, pathId?, discrete?, source?, target?, selection?, mode?, tolerance?, sampling?, limits?, background?, protectForeground?, image?, pattern?, aligned?, stampMode?, size?, hardness?, opacity?, strength?, color? }` | 编辑器画笔家族的无头驱动：brush/eraser 跑共享密度 `Stroke` 引擎，卷积族（blur/smudge/warp/dodge/burn/sponge）跑编辑器同款内核（`src/paint/conv.ts`），`color-replace` 经共享内核（`src/paint/replace.ts`）重着色匹配像素——切比雪夫 RGB 匹配带容差末端软衰减，`mode` 色相/饱和度/颜色/明度走 W3C 不可分混合，`sampling` 连续/一次/背景色板，`limits` 邻近/不连续/查找边缘（编辑器 Shift+B 工具图章同一套数学），`stamp` 把源栅格刷回图层：`image` 为项目相对路径的源、1:1 对齐刷回（无头版历史记录画笔：先用 importImage 备好目标状态再刷回）；或 `pattern` 为项目相对路径的图案瓦片，在图层上按文档空间平铺重复（PS 的图案图章；`aligned` 缺省 true 时瓦片网格锚定文档原点，false 时每次笔画以其首点重新锚定；`image`/`pattern` 二选一）；`tolerance` 0..1 挂上艺术历史门——只在当前像素与源差超过该切比雪夫距离处落笔，超过即全笔、低于其 ¾ 不落笔（PS 艺术历史画笔的容差；缺省/0 处处落笔，即普通历史画笔）；`stampMode` 正常或不可分混合（从源取色相/饱和度/明度）；编辑器的 Y 工具经同一内核从任意历史状态取源，其选项栏带艺术历史容差；`background-eraser` 为 PS 的边缘感知橡皮擦：每一蘸在笔心取色（`sampling` 连续/一次/背景色板）并擦除容差（缺省 0.5）内的匹配像素——容差末端软衰减即边缘保持，反锯齿边界按比例部分擦除；`limits` 邻近/不连续（查找边缘为颜色替换专属，拒绝），`protectForeground` 屏蔽 `color` 容差内的像素（被屏蔽像素同样打断连通泛洪）；写入即橡皮擦语义——alpha 与 RGB 同缩。`points` 为文档空间折线——笔画沿段按工具间距插值（brush/eraser 为 size 的 2.5%，clone/color-replace 为 15%），即拖拽笔刷语义；`discrete: true` 退出插值、只在给定点落章；`pathId` 改为沿存储文档路径描边（描边路径——每条子路径经同一引擎独立描画，洞绝不连线；编辑器的 描边… 对话框即同一走法）。锁定图层与非均匀/带旋转变换按编辑器绘制目标规则拒绝。`clone` 沿路径图章采样源像素——`source {x, y}` 为文档空间采样锚点（PS 的 Alt+点击）；偏移（source − points[0]）全程对齐，每次图章都采样笔画前的像素。`target: "mask"` 把笔画路由到图层蒙版栅格而非像素：文档空间直写（不过图层变换）、仅接受 brush/eraser、颜色 luma 即显现强度（白显黑藏）；图层还没有蒙版时先自动建全白蒙版。`selection {x, y, w, h}` 为文档空间裁剪矩形——笔画只落在其内（交互画笔的选区规则，经同一 doc→局部映射重采样） `dynamics`（仅 brush/eraser，确定性）：`sizeJitter`（基准尺寸的 0..1）、`minSize`（最小 dab 份额 0..1）、`opacityJitter`（密度乘数 1−jitter×rand）、`seed`——逐 dab 变化键在跨引擎一致的整数哈希上，抖动笔画逐位可重放（agent-first；编辑器笔刷共用同一引擎） |
| `applyLensProfile { id, model, maker?, focal?, parts? }` | 按内置 lensfun 数据库（1250+ 支镜头，CC-BY-SA——见 NOTICE.md）应用逐镜头标定：型号模糊匹配、按拍摄焦距插值；`parts` 分开控制 畸变（ptlens/poly3/poly5）、色散（逐通道 poly3）与暗角（pa）——默认全开。编辑器 滤镜 › 镜头配置库 对话框驱动同一套数学 |
| `liquify { id, strokes, cell? }` | PS 液化的可重放笔画序列，作用于稠密位移场（`src/paint/liquify.ts`——编辑器的 液化… 对话框跑同一套走笔，同笔画逐位一致）。工具：向前变形/顺旋/逆旋/收缩/膨胀/左推/重建/平滑/冻结/解冻 画笔加全局 重建全部/冻结全部/解冻全部/反选冻结；每笔画 `{tool, size, pressure, rate?, density?, points, amount?}`，文档像素 |
| `paintGradient { id, from, to, colors?, stops?, type?, reverse? }` | 渐变工具的无头驱动：fg→bg 线性（默认）或径向扫过图层，`from`/`to` 为文档空间端点；`reverse` 反转色带。`stops` 以编辑器工具的多停靠色带覆盖 `colors`（pos 0..1 排序、可选每停靠 alpha 0..1——绘制 alpha 随之，透明停靠即淡出至无） |
| `addPath { path }` | 存储命名文档路径（路径面板的数据，v10）：`{id, name 1..80, subpaths}`，几何为文档像素；id 在路径内唯一；首次使用把文件升到 10 |
| `updatePath { id, name?, subpaths? }` | 重命名和/或替换路径几何（校验同 addPath；id 不变） |
| `deletePath { id }` | 删除路径；删掉最后一条时整个 `paths` 数组移除 |
| `pathToMask { pathId, layerId, invert? }` | 经共享子路径内核（布尔语义生效）把存储路径栅格化为灰度图层蒙版——luma 即显现强度，路径上的 subtract 洞在蒙版上仍是洞；`invert` 填充路径的反相 |
| `pathFromImage { image, threshold?, tolerance?, name? }` | 选区转工作路径的无头版：把画布尺寸的项目图像 ALPHA 追踪成贝塞尔子路径（裂缝点阵轮廓跟随、按 `tolerance` 像素 DP 简化——即 PS 容差；洞自动成为 subtract 环，角点保持角锚点，光滑段带三次手柄）；存为命名路径，首次使用升到 v10。编辑器的 选区→路径 按钮在同一内核上跑活动选区 |

`imageSource` / `source` 原样接受 16-bit PNG、EXR 与 Radiance `.hdr` 文件
（写入前完整解码验证；项目自动升到版本 5）。`replaceImage` 的源改变容器
（`.png` → `.exr` → `.hdr` 或反向）时保留文件词干、重指向共享旧资产的所有
图层、删除旧文件。

`fill` 程序化合成 PNG——一个 `background` 十六进制底色加若干
`rect`/`ellipse` 形状（十六进制颜色）——蒙版与纯色色罩从此不需要外部脚本。
在蒙版上，luma 即显现强度：`#ffffff` 全量，`#808080` 减半。

#### apply 的回执

`compo apply` 与 MCP `compo_apply` 的回复不止一个计数。报告点名这一批**改动**的
图层（新增的，或改后不一样的）、**删除**的图层、**写入**的图片文件，并为每个
改动的图层带一份**回执**：栅格尺寸、像素的外接框（栅格空间；图层未旋转时也给
文档空间）、不透明像素占栅格的比例、按 alpha 加权的平均色；带蒙版时还有蒙版的
尺寸、显现的比例（`reveal`，luma 均值）、显现区域的外接框和一张 ASCII 示意图。
像素或蒙版被这一批写入的图层还带一张缩略图（可见像素叠在棋盘格上，≤ 128 px），
作为 MCP 图像内容返回；文本里用 `images` 按序列出。一张把整颗头显现了 94% 的
蒙版，在做出它的那一轮就看得见。

`updateLayer` 的补丁里，任何可选图层字段接受 `null` 并表示清除：
`{ "clipTo": null }` 解除剪贴。JSON 发不出 `undefined`，所以在这条规则之前，
剪贴只能建立、永远解除不了。

**试运行与预览。** `compo apply <dir> <ops> --dry-run`（MCP `dryRun: true`）
在项目的一份临时副本上跑这一批，返回同样的报告与回执，但不保存任何东西——往
项目外写入的 op（导出到指定路径）也会跳过。`--preview [out]`（MCP `preview:
true`）再把结果渲染成一张 ≤ 1024 px 的图像返回。`--preview [out] --cone`（MCP
`preview: "cone"`）只渲染这一批改动到的图层，以及它们的观感所依赖的东西——所在的
组、剪贴基底、实时蒙版来源，以及剪贴到它们上面或以它们为实时蒙版的图层——并且只
解码这些图层自己的文件；此时报告里的 `preview` 带 `scope: "cone"` 与 `layers`，
文档其余部分不在画面里（依赖范围覆盖了全部图层时，按整文档返回）。`dryRun` +
`preview` 就是
*落笔前先看*：一批准了要重做几分钟的改动，先看到它的像素。`--thumbs N` 与
`--maps N`（MCP `thumbs`）限制每层的图像数量（默认各 4，0 为不附）。图像不会
随 `opId` 重放——要再看像素，用 `compo_render`。

### 版本 9 —— 变形文字 + 伪装饰线

`text.warp` 把排好的字形经 PS 十五种预设封套之一弯曲——`style`
（arc/arcLower/arcUpper/arch/bulge/shellLower/shellUpper/flag/wave/
fish/rise/fisheye/inflate/squeeze/twist）加 `bend`/`hDistort`/
`vDistort`（-100..100）。每种样式在全零参数下为恒等；弧族在像素上
保持正圆。变形字形绘制在变形后的锚点上并按局部切线旋转（仅横排
文字——路径文字与直排忽略该字段）。`text.underline` / `text.strike`
随字形画伪下划线/删除线（有变形时沿变形路径）。编辑器文字工具带
变形…对话框（实时预览）与 U/S̶ 开关；agent 经 `updateLayer` 补丁同一
批字段。使用这些字段的文件声明 `version: 9`。

### 版本 10 —— 形状子路径（路径布尔）+ 文档路径

`path` 图层上的 `shape.subpaths` 与顶层 `paths` 数组（路径面板的命名
文档像素路径）——精确语义见上面两节。均为加法字段；使用任一者的文件
声明 `version: 10`（编辑器在首次布尔提交时自动升版；携带
`shape.subpaths` 的 `updateLayer` 补丁随补丁原子升版）。

### 版本 8 —— 图层锁定

图层上的 `locked: true` 即 PS「全部锁定」的单布尔形式：它是**编辑器**
守卫，不是合成器输入——渲染结果完全一致。置位期间编辑器拒绝绘制
（画笔/橡皮/盖章/渐变一族）、文字工具、自由变换、移动拖拽、方向键微移
与删除；可见性、堆叠顺序、不透明度/混合与重命名保持自由。ops 以同样的
方式受它约束（见下文的守卫）：会改动锁定图层的像素、蒙版、位置或存在
与否的 op，不带 `force: true` 就被拒绝；属性仍然自由，所以
`updateLayer { id, patch: { locked: null } }` 即可解锁。使用该字段的文件
声明 `version: 8`；编辑器的锁开关自动升级。

### 来源 —— 谁做了什么（加法字段，不限版本）

图层可以记录是谁做的、之后谁又写过它，笔画记录可以记下是谁加的：

```jsonc
"madeBy": "owner",                   // "owner" | "agent" —— 谁创建了这个图层
"touchedBy": ["agent"],              // 还有谁写过它的像素或蒙版，按先后
"strokes": [ { …, "by": "agent" } ]  // 每条记录：这一笔是谁加的
```

- **编辑器**盖 `owner` 的戳：编辑器会话里新建的图层是
  `madeBy: "owner"`；在里面画过（像素或蒙版）的图层，`touchedBy` 里加上
  不动。编辑器自己的笔画不是 `layer.strokes` 的记录——那是绘画引擎的，图层的像素必须
  全部是它们的光栅化；它们是会话记录（`src/paint/hand-strokes.ts`，2026-11-30 起一笔一条），
  经修订进入清单——所以 owner 的作品记在图层上。
- **ops** 盖 `agent` 的戳：op 创建的图层是 `madeBy: "agent"`；op 写过别人
  的图层，`touchedBy` 里加上 `"agent"`（agent 写自己建的图层不记）；op
  添加的笔画记录（`strokePath { record }`、`addStrokes`、`setStrokes`、
  `planStrokes`）带 `by: "agent"`，记录本身已写明是谁的除外。
- 没有 `madeBy` 的图层是**来源未记录**：来源记录出现之前的所有文档里的
  图层，以及手工或导入器写入的图层。这不是任何声明——但也不等于可以
  随便改（见下文）。

这些字段是加法字段：两种情况下渲染完全一致，不认识它们的读取器也不会
画错，盖戳不改变文档的版本号（与 `lockAlpha`、参考线是同一条规则）。

**守卫。** 每个 op 执行前都先过 `guard()`。被拒绝即整批失败——什么都不
写入——错误信息点名图层、受保护的原因和出路。受保护的有两类：

1. **锁定的图层**拒绝任何会改动它像素、蒙版、位置或存在与否的 op——
   是所有 op，不只是画笔一族。
2. **是 owner 的、或可能是 owner 的图层**——`madeBy: "owner"`、
   `touchedBy` 里有 `"owner"`、有 `by: "owner"` 的笔画记录，或者干脆没有
   记录——拒绝被**整层改写**：
   - 删除：`removeLayer`（是文件夹时，里面的每一个图层一起）
   - 像素被替换：`replaceImage`、`importImage` 覆盖它所在的文件、
     `setLayerAnimation`
   - 蒙版被换掉或按规则精修：`setMask`、`clearMask`、`setMaskSource`、
     `pathToMask`、`applyImage`、`calculations`、`refineMask`
   - 笔画记录被替换：`setStrokes`、带 `strokes` 的 `updateLayer` 补丁
   - 按参数对整层跑一遍：`warp`、`contentAwareScale`、`contentAwareMove`、
     `frequencySeparate`、`cleanMatte`、`softenBoundary`、`applyLensProfile`

   往上画永远不被拒绝：画笔类 op、填充、`heal`、`convStrokes`、
   `liquify`、`puppetWarp`、`planStrokes` 和人脸类 op 是往图层里加东西，
   不是替换已有的内容。这就是「规则」和「一笔」的区别——规则必须先问。
   （`updateLayer` 补丁把 `mask` 重新指向另一个文件也是自由的——旧蒙版
   文件还在磁盘上；锁定的图层仍然拒绝它。）

改动受保护图层的记录——带 `madeBy` 或 `touchedBy` 的 `updateLayer` 补丁
——同样受守卫：记录正是保护它的东西。

op 上的 `force: true` 就是这一批在声明：这次改动是故意的。它只管这一个
op：下一个动同一图层的 op 需要自己的那一份。来源未记录、但其实是 agent
自己的图层，说一次就放行——
`updateLayer { id, patch: { madeBy: "agent" }, force: true }`。

### 修正与审阅标记（加法字段，不限版本）

两个文档级列表把 owner 的手送到 agent 那里，也把 agent 的回答送回来：

```jsonc
"revisions": [{
  "id": "r-1ca8a245", "name": "下颌与耳朵", "by": "owner", "at": 1764100000000,
  "note": "下颌线以我的手为准",
  "layer": "owner-fixes",                       // 像素就是修正的那一层
  "strokes": [{ "kind": "density", "tool": "brush",        // 手的每一笔都是一条记录；kind 说是谁画的
                "points": [{ "x": 212.5, "y": 640, "pressure": 0.8 }], "size": 6, "hardness": 1, "opacity": 1, "color": [0, 0, 0],
                "target": "pixels", "space": "layer", "selection": false, "lockAlpha": false, "rendered": "cpu", "replay": "exact", "by": "owner" },
               { "brush": { "size": 6, "hardness": 1, "color": [0, 0, 0, 1] },   // 没有 kind：绘画引擎自己的记录（v13）
                "points": [{ "x": 212.5, "y": 640, "pressure": 0.8 }], "seed": 253814573, "by": "owner" }],
  "overlay": "images/revisions/r-1ca8a245.png", // 修正画在照片上：agent 读的就是它
  "over": "photo-ref",
  "marks": ["k-2621d0a6"],                      // 随它提交的未解决标记
  "read": { "by": "agent", "at": 1764100600000, "note": "照主人的线，规则不重画" }
}],
"marks": [{ "id": "k-2621d0a6", "rect": [20, 120, 180, 60], "text": "下颌线照这条画",
            "by": "owner", "at": 1764099900000, "layerId": "owner-fixes",
            "resolved": { "by": "agent", "at": 1764100600000, "note": "已按你的线接上" } }]
```

- **修订**是编辑器（图层 › 提交修正…）提交的一次修正：owner 的手在这一层上的每一笔
  各是一条记录、一条说明、随它提交的标记，以及一张**叠图**：文档尺寸的 PNG，修正画在
  照片（`over`）上，底图调淡让修正醒目。
- **笔画记录**写明是哪个引擎画的、靠什么重放（`src/paint/hand-strokes.ts`；加载器读到
  认不出的记录会拒绝，并点名字段）：
  - 没有 `kind`——绘画引擎自己的记录（v13）：`brush`、`points`、`seed`。经引擎精确重放。
  - `"density"`——共享的密度笔刷：默认的画笔与橡皮，GPU 引擎那条路也算。就是
    `strokePath { tool }` 收的那些（`tool`、`points`、`size`、`hardness`、`opacity`、
    `color`），加上 `target`（`pixels` | `mask`）、`space`（`layer` | `doc`）、`selection`、
    `lockAlpha`、`rendered`（`cpu` | `gpu`）、`replay`（`exact` | `approx`——GPU 那条路是
    f32，CPU 是 f64）。经密度笔刷精确重放；在选区里画的那一笔，要同一个选区才行。
  - `"conv"`——模糊、涂抹、液化、减淡、加深、海绵：`tool`、`points`、`size`、`strength`、
    `replay: "exact"`——就是 v16 的记录；经 `convStrokes` 重放。
  - `"stamp"`——仿制图章、修复、斑点修复、颜色替换、背景橡皮擦、图案图章、历史记录画笔：
    路径与设置，`replay: "none"` 加 `why`——它们要读一个记录带不走的来源。
  像素的点是图层空间的，蒙版与盖章类的点是文档空间的；每条记录都带 `by: "owner"`。
  2026-11-30 之前写的修订只有引擎的记录，其余的记在 `unrecorded` 里。
- **标记**是一块区域加一句话，两只手都可以写；`resolved` 关掉它，并记下做了什么。
- 两个列表里的 id 都不重复。这里的任何东西都不参与渲染，不认识这些列表的读取方
  也不会渲染错。
- **未读规则。** 修订没有 `read` 期间，会整层改写受保护图层的 op（上面那张清单）
  一律被拒——`force` 也不行：规则不能越过 owner 的手而不被看见。读过才放行：
  `applyOps` 的 `read` 选项（`compo_apply` 的 `read`，CLI 的 `--read r1,r2`）记下
  这一批读过了点名的那几个修订，并且在本批任何 op 运行之前生效。
  `compo_revisions`（CLI `compo revisions`；`--strokes` 取记录本身）列出等待中的东西——
  未读的修订排在前面，带说明和标记文字——把每条修订的笔画汇总在 `hand` 里（几笔、
  哪类哪种工具、几笔能重画、其余为什么不能、落在哪），并把每一张未读叠图作为图像返回。
- 只要有东西在等，每份应用报告都带 `review`：
  `{ unread: [{ id, name, layer, strokes, marks }], openMarks }`。
- 编辑器把标记画在画布上，并列在「审阅标记」面板里；两只手在同一会话里写标记和
  修订时，按条合并。

### 路径锚点 `width` —— PowerStroke 逐节点宽度（加法字段，不限版本）

路径锚点可携带 `width`：该锚点处缎带渲染的 px **直径**（T16，自建——可执行
规范没有矢量宽度）。`paintPowerStroke { id, points | pathId, size?, color?,
opacity? }` 把每条折线栅格化成变宽缎带（`pathfill.ts` 的 `powerStrokeCoverage`：
flatten 为填充会闭合，缎带丢掉闭合重复点；节点宽度落在展平顶点的均匀索引位
——直线段精确，细分曲线为文档化近似；以局部直径 ¼ 的步距盖盘、预算封顶）。
描边路径对话框的 PowerStroke 模式把宽度写入路径锚点（存入路径，一条撤销）
并经同一栅格化描边；两种方式渲染一致，故为加法字段。只经图层像素渲染。

### `lockAlpha` —— 锁定透明像素（加法字段，不限版本）

图层上的 `lockAlpha: true`（T14）即 PS 的锁定透明像素：绘画（笔/橡皮笔画、
填充、渐变、油漆桶）只落在已经不透明（alpha > 0）的像素上——合成结果两种
情况下完全一致，所以与参考线一样是加法字段、不占用版本号。经
`updateLayer { patch: { lockAlpha: … } }` 设置/清除；编辑器绘画路径与
paint ops（legacy 笔画族、`paintBucket`、原生 v2 引擎的 atop 合成）都会
按它闸门。

## 版本策略

新增可选字段保持版本 1。语义变更则提升 `version`；读取器对新版本大声报错，而不是渲染错。

来源记录——`madeBy`、`touchedBy`、笔画记录的 `by`——按这条规则属于加法字段，不占版本号：两种情况下渲染完全一致，不认识这些字段的读取器也不会画错。ops 把它们盖进任何版本的文档，所以版本号仍然只说明文档需要什么。

- **v28** —— 引擎记录上的 `target: "mask"`：这一笔画的是图层蒙版。不认识它的读取器会把这一笔画到图层的像素上，所以带着它的修订或图层 `strokes` 清单（`strokePath { brush, target: "mask", record: true }`、`setStrokes`、`addStrokes`）把文档带到 28。两个校验器在 28 接受、在 28 以下拒绝（修订与 `layer.strokes` 均然）。
- **v27** —— 笔画记录上的 `lockAlpha` 与 `selection`：一条 v2 笔画作画时的条件。不认识它们的读取器会不裁切、不锁定地重放这一笔，所以带任一字的记录把文档带到 27——经 `strokePath { brush, record: true }` 落到图层上，或进入修订——两个校验器在 27 以下都拒绝。
- **v26** —— 光栅变换配方上的 `recipe.input`：op 读的那一份文件、它的印记，以及读它时图层的位置（见「是什么做出了这一层」）。六个光栅变换盖配方时把文档带到 26；字段是加法的，不认识它的读取器会忽略。
- **v25** —— `kind: "solid"` 图层：一块平色存成 `solid.color`，不再是全尺寸 PNG（见「纯色图层与色调分带」）。不认识这种 kind 的读取器会把层丢掉，所以版本号要动；`addLayer` 与 `toneBands` 造出纯色层时把文档带到 25。`recipe` 是加法字段，自己不占版本号。
- **v24** —— `layer.faceFit` `curtainInnerL` / `curtainInnerR`：逐行的面部轮廓，取自解析结果里皮肤类的跨度（含软边补偿）——照片自己可见的脸；基于行走的表把幕帘边缘、折痕和耳朵外缘混在了一起。线稿描它，抬升后的表供渲染用。由 `faceFit` 写入；可选。
- **v23** —— `layer.faceFit` `earBands.contour`：parse 掩码自己的耳朵分割，逐行 `[t, dxInner, dxOuter]`（faceH 比例，dx 相对脸中心；dxInner = 颊|耳折线——分离线，dxOuter = 耳廓）。线稿**描**它（实测的耳朵，与原图对应——不再参数化猜耳），剪影抬升逐行跟随。可选；解析模型在场时由 `faceFit` 写入。4..120 行。
- **v22** —— `layer.faceFit` `earBands.poke`：实测可见耳过颊线的外凸量（faceH 比例，0..0.12）。照片探针显示可见耳只有 2-5px 的窄条，而趋势启发式开了 26-30px 的窗——耳窗切割现在把外缘钳到外凸量，颊→发的缝隙保住头发（苍白耳板就是缝隙被画成皮肤）。由 `faceFit` 写入；可选（旧拟合仍合法，缺省时不钳）。
- **v21** —— `layer.faceFit` 逐侧眉形：`browShape { left, right }`——`{ dx0, dx1, top, bot }` faceH 比例（dx 自面部中心，dy 自发际行）。语义掩码自身的眉跨度：解析带比真眉向内最多 9px、下缘短一行（实测 browL 差距）。带着色与眉毛发沿实测盒；缺省 = 解析几何顶上。由 `faceFit` 在可选解析模型服务时写入（见 v20）。
- **v20** —— `layer.faceParse`：人脸解析标签图——照片图层的 19 个语义
  类（皮肤、逐侧耳、眉、眼、鼻、唇、发、颈、衣），以游程对
  `{ W, H, rle: [count, class, …] }` 存储且计数和为 W*H。由 `faceParse`
  写入（需人脸解析模型 `models/face-parse-r18.onnx`，CPU ~120ms；2026-11-28 起
  入仓并打进安装包——没有它的检出，错误信息仍带获取一行命令）。被测量升级
  消费（逐侧耳带、特征形状）。加载器校验形状与类别范围；共享核心在
  `src/paint/face-parse-core.ts`。

- **v19** —— `layer.faceFit` 逐侧耳带：`earBands { left, right }`，每侧
  `{ top, bot, earring } | null`（发际行起的 faceH 比例）。一张照片可能
  **两只耳都可见**——旧的单带+侧投票结构上抓不到对称双耳（双侧都凸出 =
  没有跨侧不对称可触发 `|sl − sr|`）。每侧耳带 = 该侧皮肤行走越过自身
  最小二乘颊线趋势 0.05·maxHalf 的行；`earring` = 带内下半实测到 lum 215+
  像素（金属 vs 耳朵本体的 140-175）——阴影 pass 据此加高光耳钉。耳窗
  渐隐打开**整条带**（旧 0.35 起收的渐隐把 19px 带压成 6px 底缝，耳朵在
  幕帘下消失）；strand/lock/glint 对耳窗让位。旧 `earBand` 保留给老读取
  器（取较高的一侧）。全部可选。
- **v18** —— `layer.faceFit` 逐侧发幕表：`hairHalfL` / `hairHalfR`（与
  `hairHalf` 同约定）。头顶会倾斜——歪头的穹顶顶点偏离面部中心，对称表会
  把前肩 overshoot 进照片的白背景。冠顶行（t < −0.24）逐侧从最暗核心像素
  向外行走测量（行走期间行保持发色 lum ≤ 200；第一段持续白 ≥205 × 3px 结束
  该侧——不查 matte：u2net 把主体涂抹到可见 blur 之外，光晕会锚住边缘）；
  主体行重复对称的 matte∧暗度测量。全部可选；缺省 = 对称表顶上。

- **v17** —— `layer.faceFit` 逐侧轮廓 + 逐列发际线：`outlineL` / `outlineR`（行走逐侧实测——可见皮肤边界本来就是逐侧的；表被钳制在对称下颌模型 ±0.02——软颌发缘会让行走越入发幕）、`hairlineCols`（每 3px 列的第一段持续皮肤行，faceH 比例横跨拟合宽度——真实刘海/分缝形状；`outline` 的拱反演是回退）。`faceHalfAt` 与 `hairlineYAt` 消费这些表；全部可选字段。

- **v16** —— `layer.conv`（卷积工具即持久化记录）：图层的模糊/涂抹/
  液化/减淡/加深/海绵拖拽以数据记录——`{ kind: 'conv', tool, points:
  [{x, y, pressure}], size, strength, seed? }`，图层局部像素。图层 PNG
  是列表的光栅化：`convStrokes` 追加并立即经共享 TS 内核物化
  （`src/paint/conv.ts`；涂抹的色彩缓冲逐 dab 传递，记录按列表顺序
  回放），`softenBoundary` 从 faceFit 的实测轮廓表规划记录。编辑器的
  卷积工具追加同样的记录（人→数据）。
- **v15** —— `layer.faceFit` 实测轮廓表：拟合现在携带**这个人自己的**
  几何，而非规范模板——`outline`（脸部半宽剖面，[t, half/maxHalf]，
  t 0=发际线 → 1=下巴；校准肤色分类器从脸部中心向外走、桥接内部五官
  逐行实测）、`hairHalf`（发幕轮廓，[t, half/faceH]，发冠 −0.28 → 盒底；
  matte ∧ 照片暗色双门控）、`hairDens`（逐行发幕密度——底部可透视的
  稀疏发丝 vs 实心发体）、`earBand`（{ top, bot, side }——耳朵真正露出的
  行带与哪一侧；`null` = 双耳都被头发遮挡）、`paper`（照片自身的背景
  色调）。`faceRender`、`faceDetail`、`planStrokes` 消费这些表；旧版拟合
  回退到规范表。全部可选字段——v14 拟合仍可读。
- **v14** —— `layer.faceFit`（Genesis 脸部线）：`faceFit` 写入的拟合参数——
  调色板（肤色四档 + 发色三档，v15 加实测发冠档）、6px 光落点修正网格、
  实测几何（五官行 + 双眼偏移）、6px 规划场。由 `faceFit` 写入；
  `faceRender` 与 `planStrokes` 消费。零照片像素——只有参数。
而不是错误渲染。
