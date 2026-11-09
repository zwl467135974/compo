# 逐滤镜基准与预算

[English](benchmarks.md) | [中文](benchmarks.zh-CN.md)

本文档服务的常设规则：**性能工作对着不达标的预算做，不凭猜测**（
借鉴参考项目的方法论，与 `scripts/bench-brush.ts` 对画笔的标准一致）。
每个调整内核与算子内核都在固定测试板上量测；记录的中位数即预算——
同类机器上超出预算的内核是性能缺陷，先修再上功能。

## 方法论

- `npx tsx scripts/bench-filters.ts [--runs 5] [--doc 2000]`
- 测试板：一张确定性 2000×2000 渐变 + 种子噪声平面（无 NaN、无平地），
  所有内核共用同一平面，每次运行用新拷贝。
- 指标：5 次运行取中位数，进程预热，每次只量一个内核。
- 基线机器（2026-11-06）：12 代 Intel Core i7-12700、Node 22、
  Windows x64。**换硬件即重新基线**——预算天然相对机器。

## 基线（2026-11-06，i7-12700，5 次中位数，毫秒）

| 内核 | 2000×2000 | 类别 |
|---|---:|---|
| exposure | 6.2 | 点 · LUT |
| levels | 6.4 | 点 · LUT |
| curves | 6.4 | 点 · LUT |
| brightness-contrast | 6.7 | 点 · LUT |
| threshold | 12.7 | 点 · LUT |
| posterize | 17.2 | 点 · LUT |
| invert | 5.9 | 点 · LUT |
| black-white | 16.2 | 点 · LUT |
| gradient-map | 57.4 | 点 · 渐变带 |
| vibrance | 1170 | 点 · 浮点数学 |
| hue-saturation | 465 | 点 · 浮点数学 |
| selective-color | 285 | 点 · 浮点数学 |
| color-balance | 119 | 点 · 浮点数学 |
| photo-filter | 955 | 点 · 浮点数学 |
| channel-mixer | 33 | 点 · 浮点数学 |
| camera-raw | 4840 | 点 · 量测表 |
| calibration | 412 | 点 · 浮点数学 |
| gaussian-blur | 302 | 空间 |
| motion-blur | 1162 | 空间 |
| progressive-blur | 603 | 空间 |
| field-blur | 610 | 空间 |
| tilt-shift | 591 | 空间 |
| radial-blur | 1693 | 空间 |
| wave | 1684 | 空间 |
| halftone | 64 | 空间 |
| add-noise | 35 | 空间 |
| grain | 39 | 空间 |
| vignette | 46 | 空间 |
| bloom | 352 | 空间 |
| dither | 45 | 空间 |
| scanlines | 9 | 空间 |
| tonal-contrast | 92 | 空间 |
| rgb-split | 5509 | 空间 |
| sharpen | 395 | 空间 |
| denoise (中值) | 1120 | 空间 |
| denoise-nlm | 14050 | 空间 |
| lens-correction | 376 | 空间 |
| chromatic-aberration | 200 | 空间 |
| defringe | 281 | 空间 |
| lens-vignette | 910 | 空间 |
| contentAwareScale（−60 缝） | 85761 | op |
| patchFill（180×120 洞） | 631 | op |

## 再基线 2026-11-06（2）——色彩内核标量化

浮点数学色彩内核改为无分配标量重写，输入为整数采样处挂精确 256 项
解码 LUT（color-balance 的 balanceGamma、photo-filter 的 srgbToLin 解码、
vibrance 的解码）——同一表达式同一顺序，去掉逐像素元组/闭包分配；
位不动（rust-parity 门对未动的 Rust 引擎重跑 0-delta，npm test 285 ok，
deep parity 16/16）。类总耗时 18.6s → 3.4s：channel-mixer 45×、
color-balance 23×、selective-color 15×、calibration 10×、hue-saturation
4×、photo-filter 2.1×、vibrance 1.9×、camera-raw 1.08×（其三线性链
本就无元组，收益仅此）。未动内核同一小时复测均在基线——末跑机器
无噪声。

## 数字说明什么（2026-11-06）

1. **点类两档的差距已大部收拢。** LUT 类每 4MP 6–17ms；色彩类经上述
   标量化再基线后 0.03–1.2s——残余是 vibrance 与 photo-filter 的逐像素
   linToSrgb pow 链及 camera-raw 的三线性求值（寄存器级提升，收益递减）。
   语料裁决（色度制 hue 旋转、32 位 colorize 行为）原样存活——parity
   门即为证明。
2. **denoise-nlm（14s）与 rgb-split（5.5s）是空间类热点**——NLM 的
   7×7 搜索窗是质量的代价；任何提升都从分块或积分图入手。
3. **contentAwareScale 按设计就是超线性的**（每条缝走全图能量图）：
   2000² 上 60 缝 ≈ 86s。它是 op 不是滤镜——预算照记；跨文档尺寸的
   可比数字是每秒缝数（≈0.7）。
4. 其余都在每 4MP ≤1.2s——单次 op 的交互线以内，批量场景无关紧要
   （agent 循环只等一次）。

## 预算策略

- 内核的预算 = 基线机器上记录的中位数。
- 回归门：同类机器上超出预算 25% = 性能缺陷，先修再让功能落在该内核上。
- 给内核加功能要重跑本基准；预算只在提交里带显式再基线说明时才动。
- 深走查（16-bit/EXR 浮点合成器）走文件，由 deep-parity 门的时间体现，
  不在此列——其内核与上面量测的 8-bit 路径共享实现。

## Probe 基准（2026-11-09，i7-12700，5 次中位数，毫秒）

代理的验证循环（apply → render → probe）生死系于 probe 延迟，所以 probe
路径与内核一样入预算：`npx tsx scripts/bench-probe.ts [--runs 5]`。夹具：
确定性的 60 层 1600×1200 文档两份——无核（可稀疏形态）与带调整层+效果
（全渲染回退形态）——外加真实语料。分层表才是代理面对的现实：新修订版
以角落 asks（约 4% 画布的 bbox）探测。

| 夹具 | load | decode | compose | readout | probe 端到端（全渲染） |
|---|---:|---:|---:|---:|---:|
| 压测无核（60 图层） | 5.3 | 4.8 | 46.2 | 3.2 | 72.2 |
| 压测空间（60 图层 + 曲线 + 模糊 + 阴影） | 3.6 | 4.5 | 278 | 3.9 | 261 |
| demo/sunset.compo（512×512） | — | — | — | — | 30.6 |
| cases/parity-opaque.compo（128×128） | — | — | — | — | 2.2 |

| 分层（角落 asks） | 无核 | 空间 | 预算 |
|---|---:|---:|---:|
| 冷全渲染（含 sidecar 写） | 72.2 | 261 | ≤ 320（空间档） |
| 冷稀疏区域 | 14.1 | —（拒绝） | ≤ 25 |
| 热 memo 命中 | 6.0 | 4.7 | ≤ 12 |
| sidecar 命中（新进程） | 15.6 | 19.1 | ≤ 30 |

分层机制（src/probe-cache.ts）：合成结果按内容键控——manifest 字节加每
个被引用渲染输入的 mtime:size 戳做 sha256——命中即修订版匹配，绝不是
时间戳猜测。进程内 memo 服务 MCP 服务器的长会话；CLI 的一次性进程共享
裸 RGBA sidecar（u32 宽 + u32 高 + 像素，COMPO_PROBE_CACHE，默认
~/.compo/probe-cache，≥1 MP 文档，1 GB FIFO 修剪）。稀疏路径在图层栈
不带空间核时（无调整层、无效果、无蒙版组——文件夹蒙版拉伸到画布边界，
是画布相对量、非平移不变）且无深色资产（浮点走查没有区域模式）时只
合成 asks 的包围区域。角落 ask 的经济学：修订版在两次 probe 之间变化
是代理的常见形态，稀疏把无核栈上的 72 ms probe 变成 14 ms；memo 命中
让同一修订版的重复探测稳定在 ~5 ms，与内核成本无关（261 → 4.7）。

两条定设计的实测：真实合成内容编 PNG 在 1.9 MP 要 ~310 ms——比渲染
本身还贵——所以 sidecar 存裸像素（写 ~15 ms、读 ~15 ms、位精确是
构造性的）；稀疏路径按构造位精确（区域平移的 manifest 只动 transform
与 maskPlacement——8-bit 走查其余全部逐像素），由跨路径相等测试证明。

## 深色 probe 分层（2026-11-09，i7-12700，5 次中位数，毫秒）

B4 的稀疏栅格读一轮把稀疏路径延伸到浮点走查：深色 probe（deep: true）
现在与 8-bit 层一样，经区域平移的 manifest 只合成 asks 的包围区域——
浮点走查的 flatten/blend/clip/live-mask 全程文档空间逐像素，平移按构造
精确；拒绝集与 8-bit 一致（调整层——其几何是画布相对量（vignette 中心、
蒙版拉伸）——、效果、蒙版组）。deepcompose.ts 本体零改动：平移完全
住在 probe 的 manifest 里，共享的全渲染路径（及其 Rust 镜像）看不到
任何变化。

新夹具：2000×1400 的三个 16-bit 图层（一幅全幅），即 `stress deep` 行。
这一轮暴露的成本结构：

| stress deep | 毫秒 |
|---|---:|
| decode——一幅大 16-bit PNG 过 decodePng16（冷） | 1097 |
| composeDeep 全走查 | 382 |
| probe 冷全渲染 | 1469 |
| probe 冷稀疏（新修订版——解码被迫） | 1125 |
| probe 稀疏、热解码（MCP 会话形态） | 22.9 |
| probe 热（memo） | 1.17 |

预算：深色稀疏-热解码 ≤ 40 ms；深色 memo 命中 ≤ 3 ms；前节的 8-bit
分层预算照旧。**decodePng16 是记录在案的深色瓶颈**（一幅 2000×1400
16-bit 资产 ≈1.1 s——它在每次冷深色 probe 和每次修订版变化的再 probe
里占大头）；更快的 16-bit 解码器（或资产缓存的按修订版免解码注记）
是下一个深色性能杠杆，等工作负载开口再说。
