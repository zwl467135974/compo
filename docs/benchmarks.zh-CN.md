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
| vibrance | 2232 | 点 · 浮点数学 |
| hue-saturation | 1841 | 点 · 浮点数学 |
| selective-color | 4304 | 点 · 浮点数学 |
| color-balance | 2799 | 点 · 浮点数学 |
| photo-filter | 2022 | 点 · 浮点数学 |
| channel-mixer | 1479 | 点 · 浮点数学 |
| camera-raw | 5220 | 点 · 量测表 |
| calibration | 3945 | 点 · 浮点数学 |
| gaussian-blur | 302 | 空间 |
| motion-blur | 1162 | 空间 |
| progressive-blur | 603 | 空间 |
| field-blur | 610 | 空间 |
| tilt-shift | 591 | 空间 |
| radial-blur | 1693 | 空间 |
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

## 数字说明什么（2026-11-06）

1. **点类调整劈成相距约 300 倍的两档。** LUT 驱动的（exposure / levels /
   curves / brightness-contrast / threshold / posterize / invert /
   black-white）每 4MP 6–17ms；浮点数学的色彩类（vibrance、
   hue-saturation、selective-color、color-balance、photo-filter、
   channel-mixer、calibration）要 1.5–5.5s。差距是架构使然：LUT 类采样
   闭式表，色彩类逐像素求 RGB↔HSL/油墨数学。显而易见的提升——把
   hue-saturation 家族照点类的做法表化——是性能积压第一位（注意：
   色度制 hue 旋转、32 位 colorize 行为这些语料裁决必须活下来；过后
   重跑 parity 门）。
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
