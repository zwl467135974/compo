# 绘画方向 —— 面向原画/概念设计的数字绘画（2026-11-14）

[English](paint-direction.md) | [中文](paint-direction.zh-CN.md)

Owner 设定方向：原画师/概念设计师要能在 compo 里从草图一路画到完成稿，
不必回到 PS / SAI / CSP。本文是该方向的章程：38 条需求逐条对照真实代码
的盘点（每条判定都带 file:line 证据）、参考地图（从哪里取什么）、以及
分阶段路线。它沿用 [ps-techniques](ps-techniques.md) 的三层框架，并把
[Genesis](genesis.md) 的北极星重定义（数字绘画，2026-11-13）作为自己的
agent 侧延伸来消化。优先级经实测校准：[骑士生产实测](field-knight-paint.md)
（2026-11-16）在真实使用中验证了核心链路，并把发现提升为 P0。

**一句话论题：笔画即数据（strokes as data）。** compo 已经把文字和形状
渲染为「spec 的光栅化」、把动画渲染为「t 的函数」。绘画加入同一个模式
—— 笔画是 manifest 里的记录，像素是它的确定性光栅化。这一个决定按构造
解决了 agent 侧条目（36–38），并让人类画师免费获得一切由数据派生的能力
（重放、延时摄影、部件库）。

## 为什么是现在

- [职业占领地图](occupation-map.md)给插画（CG/厚涂/商插）的 coverage 打了
  **2/5** ——「表面活在笔刷引擎深度里」。这正是本方向：一次 core raise，
  不是一张语料任务卡。
- Genesis 北极星（2026-11-13）把「无中生有」重定义为**数字绘画**
  （Loomis 起形 → 灰度大关系 → 块面塑造 → 皮肤色 → 质感笔刷）。阶段①②
  已作为 `faceTemplate` 落地；其落地路线明确需要「质感笔刷语义」（阶段③）。
  人画师的引擎和 agent 画师的引擎是同一个引擎 —— 一份投入服务两个表面，
  这正是常设规则（能力 format-first 落地，agent 层免费获得）。
- [任务语料主线](main-line-status.md)的方向决定（「PS 是老师不是靶子」）
  和 owner 设定的桌面采用闸门（ps-techniques Goal 2 #4：「触感广度的
  工作要从画师实际报出的摩擦清单里长出来」）都指向这里：这份 38 条清单
  就是那张摩擦清单。

## 实测校准 —— 骑士生产测试（2026-11-16）

真实项目（roguelike-build）让 agent 用纯 op 给游戏资产加细节——甲片缝线、
雕纹、铆钉、边缘磨损、颗粒；一个 37 op 批次。结论：**核心绘画链路是好的**
（strokePath 线质量、实时蒙版、probe/bisect 循环——不许回退）。缺口恰好落在
盘点预言的地方（"没有动力学通道、没有笔尖形状、没有笔画数据"），外加三个
从编辑器侧看不见的无头工作流阻塞项。每条发现现在都有路线槽位；脸部真实感线
（Genesis 阶段③ / C5 厚涂品味闸门）消化的是同一批工作——一次引擎 raise
同时服务游戏资产画师、人类画师和脸部管线。

| 实测发现 | 阻塞了什么 | 审计条目 | 路线槽位 |
|---|---|---|---|
| F1 无空白绘画层 | 无头 agent 不碰文件系统就无法开始作画——破坏 ops 唯一变更面的纯粹性 | 新增（工作流） | **P0.1** |
| F2 v13 `brush` spec 被无头路径拒绝 | 最新笔画语义（笔通道、重放）CLI/MCP 用不了——正是大师级脸部线需要的压感路径 | 1, 36–38 | **P0.2** |
| F3 paintProcedural 无视目标 alpha | 给非矩形主体加纹理——最高频的质感操作——静默污染全画布 | 8 相邻 | **P0.3** |
| F4 无图片/纹理笔尖 | 绘画感表面靠叠层假扮，op 数 3–5 倍；Genesis 阶段③的质感笔刷语义就是这个 | 6 | **P1.3** |
| F5 flow 与 opacity 不分 | 罩釉/渐次堆积要 N 条低 opacity 笔画（脸部渲染的罩釉因缺这个原语只能逐像素手搓） | 10 | **P1.2** |
| F6 无 taper | 线稿收锋（睫毛线、发丝、刀光）要多段变宽路径，op 数 3–4 倍 | 4 | **P1.2** |
| F7 无预设系统 | 37 op 里重复 25+ 组参数块；一致性靠自觉 | 11 | **P3.2** |
| F8 笔画 × 骨骼帧 | 笔画数据化 × 骨骼动画 | 38 相邻 | **P4.2**（或 roguelike 集成层） |
| F9 程序化文档缺口 | `setMaskSource` 透明主体配方无文档 | — | **P0.4** |

PS 大师级真人质感这条升级方向（Genesis 脸部线明言的：压感软笔刷、纹理
笔尖、flow 罩釉、smudge 混合、taper 线稿手感）与这份实测报告要的是同一批
raise。P0 因实测报告而生；P1–P3 携带它的证据。

## 盘点 —— 38 条 vs 代码（2026-11-14）

图例：✅ 覆盖 · 🟡 部分 · ❌ 缺失。判定来自全源码审计（2026-11-14 三路
并行扫描）；行号是证据，不是叙述。

### 一 压感与输入（最优先块）

| # | 需求 | 判定 | 证据 |
|---|---|---|---|
| 1 | 压力控制粗细/浓度/流量，各自可开关 + 映射曲线 | ❌ **压力只进浓度** | `addStamp`：`eff = pressure * pressureFor()` 只乘 kernel 密度（`src/paint/stroke.ts:199`）；笔尖直径在构造时固定（`stroke.ts:146-160`）；无映射曲线。种子化的 `sizeJitter` 能逐 dab 变粗细但只在 op 侧、且是随机不是压力（`stroke.ts:27-37`，仅 `src/ops.ts:1832-1840` 接线；编辑器构造 `Stroke` 时不带 dynamics，`editor/src/tools2d.ts:201`） |
| 2 | 倾斜/笔身旋转影响笔尖形状与方向 | ❌ | `tiltX/tiltY/twist`：全仓零命中（只有 Warp Text 预设名叫 "twist"） |
| 3 | 速度动态（画快变细/变淡） | ❌ | 笔画路径上没有任何速度输入 |
| 4 | 起笔收笔自动出锋，长度可调 | ❌ | 无 taper 代码 |
| 5 | Wacom/绘王/XP-Pen/Windows Ink，低延迟，快速下笔不丢点 | 🟡 | `PointerEvent.pressure` 已消费（`tools2d.ts:203,349`）——OS ink 路径（WebView2/Chromium）默认为所有 HID 板子送压力。但输入按 pointermove 逐事件处理，无 `getCoalescedEvents`、无 `pointerrawupdate`、无 rAF 批处理（全仓 0 命中）→ 快速笔画丢采样；每次 move 同步跑全栈 `recompose()`（`editor/src/document.ts:1739`）→ 延迟预算未测量。笔侧按键不支持（`e.buttons` 只判了中键平移，`editor/src/main.ts:718`）。真机矩阵未测 |

### 二 笔刷引擎

| # | 需求 | 判定 | 证据 |
|---|---|---|---|
| 6 | 图片笔尖、纹理笔尖、双重笔刷 | ❌ 只有圆+硬度 | `TipParams = {diameter, hardness}`（`stroke.ts:16-21`）；图片只能作为独立 stamp 工具盖章（历史 `src/paint/restore.ts`、图案 `editor/src/pattern-stamp.ts`、仿制图章） |
| 7 | 间距/散布/角度抖动/圆度/跟随方向 | 🟡 | 间距硬编码 `SPACING_FRACTION = 0.025`（`stroke.ts:52`）；种子化 `StrokeDynamics`（粗细/浓度抖动 + seed）存在但只在 op 侧；散布/角度抖动/圆度/方向跟随：无 |
| 8 | 纸纹/画布纹理叠加 | ❌ | `grain` 是独立调整；无笔尖级或笔画级纹理 |
| 9 | 混色笔：带色、拾取底色、湿边 | 🟡 | 涂抹通过 tip buffer 拖色（先沉积再取回，`src/paint/conv.ts:231-251`）；无参数化混色笔（load/flow/wetness），无湿边（0 命中） |
| 10 | 流量与不透明度分开；喷枪式累积 | ❌ | `opacity` 是整笔上限（`stroke.ts:40`）；全仓无 flow —— 注意 GUI 演示文案*声称*有流量滑杆（`gui/assets/index-qIFK2Day.js:292`）而选项栏只绑了大小/硬度/不透明度/平滑（`editor/src/main.ts:4777-4780`）—— 文案超卖了代码，要修；停笔不累积（无 timer，0 命中） |
| 11 | 预设库（分组/搜索/收藏）+ `.abr` 导入 | ❌ | 无预设系统、无 `.abr`（src/、editor/、gui/ 全部 0 命中） |
| 12 | 橡皮共引擎，一键切换 | ✅ | 同引擎上的 `eraser: boolean`（`stroke.ts:41`），E 键切换（`tools2d.ts:201`）；背景橡皮是独立的颜色匹配核（`src/paint/erase.ts`） |

### 三 线稿手感

| # | 需求 | 判定 | 证据 |
|---|---|---|---|
| 13 | 抖动修正可调强度 + 拉线模式 | 🟡 | 位置上只有一条指数低通（`PaintState.smoothing` 0..0.9，默认 0.5，`tools2d.ts:31-32,337-342`）；无拉线模式 |
| 14 | 矢量线稿层：事后改粗细、调节点、按交点擦除 | 🟡 | path 基础设施强（v10 文档路径、布尔、锚点编辑、描边路径）但**没有宽度通道** —— 描边均匀；无逐节点宽度、无交点擦除 |
| 15 | 直线/曲线/椭圆/透视尺 | 🟡 | shape 工具 rect/roundrect/ellipse/line 都有但 Shift 角度吸附对 line 被跳过（`tools2d.ts:899-904`）；贝塞尔 pen 有；透视尺：无（auto-upright 是检测不是绘制辅助） |
| 16 | 对称绘制：镜像/多轴/径向 | ❌ | 绘画对称代码零命中 |

### 四 上色

| # | 需求 | 判定 | 证据 |
|---|---|---|---|
| 17 | 油漆桶：间隙闭合、参考其他图层、扩展像素 | ❌ **根本没有油漆桶工具** | 只有 fillFg/fillBg 命令（`tools2d.ts:1374-1381`）和魔棒（`selection.ts:141-148`）；`src/paint/replace.ts`/`erase.ts` 里的连续性洪泛核是可复用的地基；间隙闭合全仓无 |
| 18 | 套索填充（圈出即填） | 🟡 | 套索选区 + 填充命令两步可组合（fill 受选区掩码约束，`tools2d.ts:833-836`）；无一手势 |
| 19 | 锁定透明像素/剪贴蒙版/参考图层 | 🟡 | 剪贴 ✅（`clipTo`，v2）；锁定透明像素 ❌（只有整层 `locked`）；魔棒可选拼合取样，填充不能 |
| 20 | HSV 轮/三角拾色器、最近用色、调色盘混色区 | ❌ UI | 编辑器用原生 `<input type="color">`（`editor/index.html:234-235`）；引擎侧 `swatches`（v12）有、编辑器无 UI；无最近用色、无混色区 |
| 21 | 画笔状态 Alt 吸色，可取样当前层/全部层 | ✅（当前层） | Alt = 吸管带取样环（`tools2d.ts:172-173`，`main.ts:1114`）；吸管上按 Alt 取背景色（`tools2d.ts:672`） |
| 22 | 渐变映射、色彩平衡等统一色调的调整层 | ✅ | `gradient-map`（`src/adjustments.ts:1458`）、`color-balance`（:1514）、curves/levels/HSL/vibrance 全有 —— 共 39 种调整 |

### 五 画布操作

| # | 需求 | 判定 | 证据 |
|---|---|---|---|
| 23 | 旋转视图 + 水平翻转视图（查型），一键，不动文档 | 🟡 | 视图旋转 ✅（`r` + 旋转工具，仅视图，`viewport.ts:25-27`）；**视图翻转 ❌** —— 只有翻文档（`flipCanvas`，`document.ts:1988`），会改像素 —— 查型刚需缺失 |
| 24 | 平移缩放顺滑；8K+ 画布、大笔刷不卡 | 🟡 | 即时光标锚定缩放（无缓动，够用）；tile 引擎 + 脏区 putImageData（`src/paint/tiles.ts`、`live.ts:62-85`）；但每 move 全栈 recompose + 每 stamp O(直径²) 且间距与尺寸成比例 → 8K + 大笔刷未证明；GPU 双路径存在、默认关、CPU 权威（`editor/src/gpu-stroke.ts`） |
| 25 | 悬浮参考图窗口：置顶、可吸色 | ❌ | 无 |
| 26 | 导航器 + 第二视图 | 🟡 | 导航器 ✅（小地图 + 视口框 + 缩放条，`navigator.ts:11-16`）；第二视图 ❌（tab 按文档分） |

### 六 构图与造型辅助

| # | 需求 | 判定 | 证据 |
|---|---|---|---|
| 27 | 透视网格、消失点吸附（一/二/三点） | ❌ | 无 |
| 28 | 选区变形/液化/操控变形 | ✅ | 自由变换 + 四角扭曲 DistortWarp（`tools.ts:81-83`）、液化全套（`src/paint/liquify.ts`）、ARAP 操控变形（`src/paint/puppet-mesh.ts` + op）、内容识别缩放/移动/修复 |
| 29 | 快速蒙版 + 套索配大笔刷铺大色块 | 🟡 | 套索 ✅、笔刷到 5000px ✅（`ops.ts` size 上界）；快速蒙版 ❌ |
| 30 | 3D 模型/截图当底稿 | ❌ | 无 3D 代码 —— **建议延后**：图片导入（已有）覆盖截图路线；应用内 3D 人偶与 Genesis 边界冲突（资产是管线的一层，不是北极星） |

### 七 流程与兼容

| # | 需求 | 判定 | 证据 |
|---|---|---|---|
| 31 | PSD 读写保真（图层/混合/蒙版/剪贴） | 🟡 | 读强（223/258 oracle 地板，已定格为回归门）；写有（`src/psd-write.ts`，ag-psd）但图像层导出为烘焙像素（效果烤进像素），**真 mask 通道/剪贴链不写回** —— 缺的是写半边 |
| 32 | 快捷键 PS 一致可自定义；数位板快捷键、径向菜单 | 🟡 | 数据驱动键表 + PS 默认 + 重映射对话框（`keymap.ts`、`main.ts:1998-2071`）✅；笔侧按键 ❌、径向菜单 ❌（有命令面板替代） |
| 33 | 撤销步数多、自动保存、崩溃恢复 | 🟡 | 双轨历史 100 步（`document.ts:88`）；3 秒自动保存 + tab 恢复（`main.ts:377-395`）；无崩溃 journal（笔画中途崩溃丢手势） |
| 34 | 录制作画过程（延时摄影） | ❌ | 无 —— strokes-as-data 之后**免费**（笔画带 t，时间线走它） |
| 35 | 动作录制与批处理 | 🟡 | 批处理/ops-as-data 是 compo 强项（39 种 op、`compo batch`、`.atn` 回放）；把人手手势录成 op/笔画数据 ❌（同一个 strokes-as-data 解锁） |

### 八 agent 侧（compo 独有）

| # | 需求 | 判定 | 证据 |
|---|---|---|---|
| 36 | `strokePath` 点带压力/倾斜/速度 | ❌ | `points: Array<{x, y}>`（`src/ops.ts:213`），`lineTo` 不带压力 → 恒 1（`ops.ts:1844`）；编辑器描边路径同样硬编码压力 1（`tools2d.ts:635-637`） |
| 37 | 人手笔画导出成数据、逐位重放 | ❌ | 笔画不落盘（编辑器只在内存里存 `{x,y,p}` 用于 GPU→CPU 回退重放，`tools2d.ts:66`）；确定性地基已在（density 模型 + 种子哈希，双引擎一致） |
| 38 | 笔画按部件局部坐标保存、随变换重放 | ❌ | 无 —— v12 keyframes 的 `along` 和形状图层 transform 是模式先例 |

**得分：约 8 项完整 · 14 项部分 · 16 项缺失。** 全缺失的分布不是随机的：
恰好是「笔刷引擎没有动力学通道、没有笔尖形态、没有笔画数据」。一次
core raise 全覆盖。

## 参考地图

本地优先（两个兄弟仓都是宽松许可、且本来就是项目的指定可执行规范），
外部其次（只读规范，注意许可）。

### photocraft `crates/paint` —— 整台引擎的可执行规范

二号参考里已经有一台完整的 Photoshop 级绘画引擎，clean-room、Rust、
MIT/Apache-2.0（`crates/paint/src/`）：

- `brush.rs` —— 计算笔尖 + 采样笔尖、TipShape、**形状动态、散布、纹理、
  双重笔刷、颜色动态、传递、笔姿势、噪点、湿边、积累、平滑**、混色笔、
  预设。
- `dynamics.rs` —— 点→dab：**拉线平滑（最长 100 px）、指数平滑、距离
  间距、速度间距（约 8 ms/dab）、带每段 dab 上限的喷枪积累**、像素网格
  吸附。
- `render.rs` —— dab→笔画缓冲→表面，带 **PS 语义的「不透明度 vs 流量」**
  （正是我们的第 10 条）。
- `StrokePoint {x, y, pressure, tilt_x, tilt_y, rotation}` —— **确定性
  笔画即数据**，抖动 = hash(笔画种子, dab 序号) —— 第 36–38 条在参考里
  已是现成形状。
- `symmetry.rs`、`presets.rs`、`mixer.rs`、`replace.rs`、`bg_erase.rs`、
  `mip_cache.rs` —— 清单上的其余项。
- `procedural.rs` —— **种子化 value-noise/fbm 无缝图案瓦片**，供内置
  预设的纹理笔尖使用（原创代码，`hash2` 种子化、完全确定性、无捆绑
  笔刷文件）：纹理笔尖图案源的规范——同一确定性模式也适用于 Genesis
  脸部线阶段③的毛孔纹理瓦片。
- `crates/psd/src/abr.rs` —— **.abr 读 + 写**：v1/v2 计算笔尖
  （直径/硬度/角度/圆度/间距）+ 采样笔尖（8/16 位、RLE）、v6–v10 分节
  （`samp`/`patt`/`desc`/`phry`）；纹理/双重笔刷的 descriptor 目前以原始
  Descriptor 返回、未解析成结构体 —— 在其上做增量解析即可。
- `crates/tablet/` —— wintab / AppKit / X11-XI 数位板输入源（Tauri 壳
  未来原生输入的路径）。
- `docs/control-protocol.md` —— `ui.pointer {events:[{kind, x, y,
  pressure?, tiltX?, tiltY?, rotation?}]}`：agent 握笔协议，其超时幂等
  语义与 compo 的 opId 重放一脉相承。

已同步至 2026-11-15：盘点之后的改动是 PSD/CMS/IO 基础设施——绘画引擎
本身未变，盘点的判定继续有效。

按常设规则，photocraft 只作*规范不作依赖* —— 但它就是规范：逐特性移植
进 `src/paint/`（TS）+ `engine-rs/src/`（Rust 镜像），过 parity 门，
每个行为对照真实 PS 文件/笔刷验证，而不是只对照 photocraft 的输出。

### Compositor-ref（主参考，Swift/AppKit）—— 取什么

已同步至 **v1.6.7**（2026-11-16）。`Compositor/Document/BrushStroke.swift`
（1225 行）：间距携带 `distanceToNext` 余量跨事件、笔尖 blit 限位
（≤160 px 预渲染 stamp；`gridTip` ≤3000 px 走 1:1 blit；再往上才退回
径向渐变逐 dab 绘制）、逐 dab `pressures[]`、整笔不透明度覆盖上限、GPU
段流式传输带两端动态。另有 `penPressure(event)` 数位板管线、
`PatchPixels.c`（多尺度 PatchMatch 填充 —— 已移植为 patchfill）和
`GuidedMatte.swift`（导向滤波 —— 可用于平滑压力导出的覆盖）。盘点之后
新增的：

- **Anti-alias off = 铅笔模式**（v1.6.7，BrushSettings 的 `antialiased`）：
  AA-off 会绕过预渲染 `gridTip`/`stamp` 的快速路径（它们要求
  `antialiased`），并以 `setShouldAntialias(false)` 绘制——画与擦都是硬
  像素边（`PencilTests.swift` 即行为规范）。它是笔尖模型上的一个开关，
  不是独立工具；正是骑士（游戏资产）画师每天工作的锐利像素场景。
- **平滑滑杆就是拉线式防抖**（`BrushStroke.swift:313`）：笔画先以一段
  临时直线尾巴绘制——永远不落后于光标——然后被线拉直。这个 UX 细节
  （而不只是滤波器本身）就是第 13 条拉线模式的规范。

### 外部（只读规范，注意许可）

- **libmypaint（ISC 许可）** —— stamping 模型：半径由压力输入驱动、
  dabs-per-radius 间距（对数空间）、涂抹（smudge）、速度与倾斜输入、
  水彩感的颜料/光谱混色。ISC 允许移植数学；笔刷定义（.myb）是 CC0。
- **Krita** —— 动力学 *UX* 范式：传感器→曲线编辑器（每通道独立开关 +
  可编辑映射曲线 —— 恰是 owner 第 1 条）、防抖两档（加权平滑 vs 拉线）、
  paintop 可插拔引擎。
- **Inkscape PowerStroke LPE** —— 变宽度矢量描边 + 可拖的逐节点宽度
  手柄、非破坏：第 14 条在 compo 现有 path 图层之上的形状。
- **One Euro Filter**（作者官方实现）—— 自适应平滑（慢则强、快则弱）：
  低延迟防抖；另有 web 端 `stroke-stabilizer` 库作拉线的浏览器侧参考。
- **W3C PointerEvents** —— `getCoalescedEvents()`（取回帧间每个硬件
  采样，含 pressure/tiltX/tiltY/twist）、`pointerrawupdate`（Chromium
  高频原始路径）、`getPredictedEvents()`（预测渲染）：浏览器输入工具箱
  全套；Tauri 壳（WebView2）经 Chromium 全部继承。

## 路线（五个阶段，每阶段带闸门）

全程遵守常设约束：CPU 完备且 CPU 权威（owner 政策 2026-11-03；GPU 只
加速）、format-first（agent 层免费获得）、每个 core raise 带它的 UI
affordance、每次引擎改动过 TS+Rust parity 门、文档双语同提交。

### P0 —— 实测阻塞项（2026-11-16，源自骑士生产测试）

小而锋利，以天计而非以周计；立刻解锁 roguelike 项目的生产线，同时为 P1
的表面去风险。修法草案直接来自实测报告。

1. **空白绘画层**（F1）：`addLayer` 接受不带 `imageFile`/`imageSource`
   的图像层——惰性 tile 光栅在第一笔落地时物化（像素仍是光栅化结果；
   画之前不落任何东西）。agent 路径只需
   `{op:'addLayer', layer:{id, kind:'image'}}`。
2. **原生引擎转发**（F2）：CLI/MCP 的 `strokePath` 携带 v13 `brush` spec
   时探测原生引擎并自动转发（parity 照常把关）；无引擎时报错文案自带
   一行切换指引。TS 侧两种情况都校验 spec——静默回退 legacy 字段是 bug，
   不是路径。
3. **保 alpha 的程序化纹理**（F3）：`paintProcedural` 增加
   `alpha: 'preserve' | 'overwrite'`（默认 preserve：程序化像素只落在
   目标已有 alpha 之内）；`setMaskSource` 配方写进 op 注释，作为显式
   蒙版的替代路径。
4. **透明主体配方进文档**（F9）：paintProcedural / definePattern /
   stamp(pattern) 的 op 注释带上三行「颗粒 → 蒙版 → 混合」工作流；
   手册补无头绘画一节。
   验收：骑士试点的 37 op 批次重放时，工程目录之外零文件系统写入；
   v13 brush spec 经原生引擎被接受；颗粒只落在甲片上；probe 点稳定。

### P1 —— 笔画引擎核 + 笔画数据化（v13）

解锁性 raise；覆盖条目 1–5、7、10、36–38 及 34/35 的地基——现在带着
生产证据：骑士一个 37 op 批次内接连撞上 F2（spec 被拒）、F4（无笔尖）、
F5（无 flow）、F6（无 taper），而 Genesis 大师级脸部线的压感路径同样被
F2 卡死。

1. **输入管线**：消费 coalesced 事件 + 与 rAF 解耦的笔画输入缓冲；
   绘画层只从自己的脏 tile 合成（消灭每 move 全栈 recompose）；先测量
   并预算首 stamp 延迟（dev 机 <50 ms 目标）。设备矩阵闸门：Wacom +
   绘王 + XP-Pen 在 Windows Ink 下，脚本化快速笔画Harness 的丢点数 = 0。
2. **动力学通道**：压力/速度/倾斜/(旋转) → 粗细/流量/浓度，各自独立
   开关 + 可编辑映射曲线（Krita 的传感器→曲线 UX；photocraft
   `dynamics.rs` 作数学规范）。起收笔出锋长度可调（第 4 条）。流量与
   不透明度按 PS 语义分离 + 喷枪积累（photocraft `render.rs`）。
3. **笔尖模型 v2**：图片笔尖 + 纹理笔尖 + 双重笔刷；间距/散布/角度
   抖动/圆度/方向跟随成为 stamp 参数；间距成为参数（photocraft/
   Compositor 的余量携带；大笔尖用 libmypaint 的对数空间间距）。
   Genesis 阶段③（脸部线的皮肤质感语义）直接消化它——F4 的"3–5 倍
   叠层假扮"正是脸部渲染在逐像素代码里付过的同一笔税。
4. **笔画进 manifest（格式 v13）**：绘画层携带 `strokes` 记录（点带
   `pressure/tiltX/tiltY/rotation/dt`，笔刷规格按 id 引用）；像素仍是
   其光栅化（text 图层的模式）。`strokePath` 获得同样的可选逐点通道
   —— 向后兼容（裸 `{x,y}` = 压力 1）。只走 IEEE-f64，TS/Rust 逐位
   一致，人手笔画在两个引擎里都逐位重放（第 36–38 条按构造解决）。
5. **编辑器**：选项栏加动力学区（开关 + 曲线编辑器）；笔画导出 =
   `compo export-strokes` / 存档字段（第 37 条的人手→数据桥）。
   验收：固定合成笔画（线性压力坡）探针实测粗细/流量曲线；重放
   parity TS↔Rust 0 delta；录一段人手笔画重放逐像素一致。
   无头闸门已落地（test/paint-p1.test.ts，10 项探针）：压力→粗细、fade
   taper、flow 积累、整笔 opacity 上限、种子化散布、铅笔 AA-off、纹理
   笔尖颗粒、湿边轮辋、色彩动力学、笔画数据化重放（setStrokes/addStrokes
   经同一 v2 核心重新物化层 PNG——记录即 spec，PNG 是其光栅化）。引擎侧
   语义（映射曲线、倾斜、喷枪积累、双笔刷、混色笔）原生早已具备
   （engine-rs/src/paint/brush.rs —— T 系列移植）；TS 转发器经同一核心
   调用它们。

### P2 —— 线稿手感与上色（SAI/CSP 块）—— 已落地（T 系列移植）

条目 13–21、23、25 已于 2026-11-14..16 交付：拉线 + One-Euro 防抖（v2
引擎在自己的走笔内平滑——`BrushStroke` 的临时直线尾巴 UX）、对称（镜像/
多轴/径向 + 编辑器叠加层）、PowerStroke 式矢量宽度（`paintPowerStroke`）、
带灭点吸附的透视辅助、填充 v2（容差 + 补洞 + 扩展）、锁定透明像素、HSV
色轮取色器、视图水平翻转（画布不动）、悬浮参考窗（T15）。编辑器笔画输入
消费 coalesced 事件（P1.1）。

条目 13–21、23、25。

1. 防抖升级：三档（原始 / 指数 / 拉线带长度）+ One-Euro 自适应选项；
   拉线模式。
2. 对称：镜像（左右）、多轴、径向（移植 photocraft `symmetry.rs`
   语义；编辑器叠加 + 引擎盖章镜像）。
3. 矢量宽度：形状图层上加 PowerStroke 式逐节点宽度（Inkscape LPE 作
   UX 规范；引擎把变宽飘带经现有 pathfill 覆盖核 splat）+ 按交点擦除；
   line 工具补 Shift 角度吸附。
4. 透视助手：一/二/三点网格 + 消失点吸附（叠加 + 可选笔画吸附；
   agent op `setPerspectiveGrid`，agent 拿到同一副脚手架）。
5. 填充 v2：真正的油漆桶（容差 + 间隙闭合 + 取样：图层/拼合 + 扩展
   像素，复用连续性洪泛核）；一手势套索填充；锁定透明像素；快速蒙版。
6. 色彩 UX：HSV 轮/三角拾色器、最近用色、v12 swatches 引擎面上的调色
   盘区；视图水平翻转（视口镜像，文档不动）。
7. 参考窗口：悬浮置顶图片面板，吸管穿透。
   验收：合成抖动输入的防抖残幅探针；对称探针（径向 N=6 落 6 个旋转
   dab）；缺口轮廓夹具上的间隙闭合探针。

### P3 —— 质感与完成稿（Painter/厚涂块）—— 除性能程序外已落地

条目 8、9、11、31、33、34 已随 T 系列交付：混色笔参数化（T17）、湿边、
画布纹理笔画质感、预设系统 + `.abr` 导入（`src/abr.ts`）、PSD 写入第二轮
（真 mask 通道，T20）、崩溃 journal（T21），以及本轮新增的
**延时摄影**（`render --timelapse <layerId>`：每条笔画后的合成帧，
GIF/APNG；`src/timelapse.ts`）。性能程序已实测而非猜测：8K 画布 +
300px 笔刷 = 无头 0.8 秒（`scripts/perf-budget.mts`；成本在 8K PNG 编码，
不在引擎）；交互首 stamp 预算由 GPU 孪生与设备矩阵承担。

条目 8、9、11、24（深水）、31、33、34。

1. 混色笔参数化（load/flow/wetness/clean）在 smudge tip-buffer 基座上
   （photocraft `mixer.rs` + libmypaint smudge 作规范）；湿边；画布纹
   理笔画质感（`paintProcedural` 的 grain 升为笔刷级纹理通道）。
   Genesis 脸部线剩下的工艺缺口（向 PS 大师级皮肤档迈进的柔化混合）与
   C5 厚涂品味闸门都消化这一条。
2. 预设库 UI（分组/搜索/收藏）+ `.abr` 导入（photocraft `abr.rs` 作
   规范：先采样笔尖 —— 90% 场景 —— 后计算笔尖；纹理/双重 descriptor
   随后）。内置入门套件 + CC0 的 libmypaint 笔刷定义。
3. 性能专项：dev 机上 8K 画布 + 300 px 笔刷预算（mip 缓存笔尖 per
   photocraft `mip_cache.rs`、对数空间间距、 scalloping 修正、消灭
   recompose）；GPU 路径保持 opt-in 加速、CPU 权威。
4. PSD 写入保真第二轮：栅格蒙版 + 剪贴链写成真 PSD mask 通道
   （ag-psd writer），用语料 re-save verdict 作门。
5. 延时摄影：笔画带 t → 走既有 v12 时间线机制把笔画列表走成
   GIF/APNG；崩溃 journal 护住手势中途。
   验收：在 Genesis 头像渲染上跑一段厚涂（阶段③的质感笔刷语义 ——
   两个程序共享这道门）；PSD re-save verdict ≥ 当前地板。

### P4 —— agent 深化 —— P4.1 已落地；P4.2 按设计缓议；P4.3 就是脸部工作

1. **MCP 握笔驱动已落地**（T22）：`compo_stroke`——点带笔通道，走 op
   管线 + opId 重放语义；笔画库 op（`addStrokes`/`setStrokes`/
   `exportStrokes`）全部在线，且自 P1.4 起记录可在无头侧重新物化。
2. **部件局部笔画坐标随变换**——v13 设计下大部分免费（记录是层局部
   坐标；PNG 在层变换下光栅化），跨部件重放的坐标归一化是
   roguelike 集成层的增量，随实测报告 F8 一并缓议在那里。
3. **Genesis 阶段③–④**：脸部线的皮肤质感语义升为笔刷预设 + 参数化
   管线终态——剩余的主要工作。本轮已见血：
   `scripts/genesis-face-paint-v2.ts` 把实测构造画成 17 笔带压力收锋的
   v2 笔画（经转发器 442 ms；strokes-as-data 记录进 manifest），叠在
   真照片上验证对位——它暴露的逐照片几何差（发际拱、眼大小、下颌宽）
   就是下一轮实测修正清单。

compo 独有表面，在 P1 的通道存在之后。

1. MCP：握笔驱动工具（photocraft `ui.pointer` 语义搬到 compo 的 opId
   模型上），agent 能带压力逐笔画起稿；笔画库 op（`addStrokes`/
   `exportStrokes`）把笔画记录当作可组合资产。
2. 部件局部笔画坐标骑层变换（第 38 条；战斗帧部件库方向直接消费）。
3. Genesis 阶段③–④：皮肤 ramp 与质感笔刷语义作为笔刷预设；参数化
   管线终态与同一个引擎共享。

**明确延后（owner 可见，不是遗忘）**：应用内 3D 底稿（30）—— 图片
导入 + 外部 Blender 渲染覆盖这条路线，且它在确定性创作论题之外；第二
视图（26）、径向菜单（32）—— 便宜票，哪张语料任务卡需要就插在哪；
笔侧按键重映射随 P1 的输入工作落地（设备矩阵显示需求的话）。

## 仪器纪律（每道闸门可探针验证）

与语料程序的规则一致：探针点跨迭代保持稳定；用合成真值输入（线性压力
坡、正弦抖动、缺口轮廓）让每台仪器有精确期望值；TS↔Rust pixel-hash
0 delta 是常设 parity 门；人手笔画导出 → 重放 → 光栅逐字节一致是
strokes-as-data 门；第一张端到端验收是一张真实原画任务卡（线稿 → 平涂
→ 塑造 → 完成），由人手在编辑器里跑，agent 重放同一组笔画到逐位一致的
完成稿。
