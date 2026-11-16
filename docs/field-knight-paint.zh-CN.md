# 实战缺陷清单 —— agent 用 compo 绘制游戏角色细节（2026-11-16）

> 来源：roguelike-build 游戏项目实战试跑。任务：agent 纯 op 操作（无生成模型、无外部素材贴图），
> 给代码绘制的骑士帧（256×192 逻辑 / 1024×768@4×）补细节——甲板缝线、纹样、铆钉、边缘磨损、表面颗粒。
> 工程 37 op 单批应用 + 渲染对比 + 逐层开关 bisect。本文是给修复排期的严格清单，每条带复现与证据行号。
>
> 结论先行：**核心绘画链路成立**（strokePath 描边质量、活体蒙版、探针闭环都好用）；
> 缺口集中在"agent 无头工作流的通路"与"笔刷引擎深度"。

## P0 —— 阻塞 agent 无头工作流

### F1 `addLayer` 无法创建空白绘画层

- **现象**：`addLayer` 无 `imageFile`/`imageSource`/`text` 时直接抛错，agent 想要"新建空图层开始画"没有通道。
- **证据**：`src/ops.ts:731`（throw）；addLayer case 全文只有 image/gif/text 三条 materialize 路径。
- **本次绕行**：手写 4 张 1024×768 透明 PNG 落盘再 `imageSource` 导入——绕开了"ops 是唯一 mutation 面"的纯度。
- **影响**：无头 agent 必须写文件系统才能开始绘画；`strokes-as-data`（v13）的"笔画是 manifest 记录"哲学下，空白画布层本应是一等公民。
- **建议**：`addLayer` 允许 image 层缺 `imageFile`（tiled raster store 本就按需 materialize），或加 `addPaintLayer` 语法糖。

### F2 v13 `brush` spec 在 TS headless 全量拒绝

- **现象**：`strokePath` 带 `brush` 字段即抛错："renders only through the native engine — run it via the native CLI/MCP"。
- **证据**：`src/ops.ts:1823`。
- **影响**：最新笔画语义（stylus 通道、strokes-as-data 重放）在 TS CLI/MCP 的 agent 侧断头；本试跑只能用 legacy 字段（tool/size/hardness/opacity/color）。双引擎的"能力 parity by construction"对 agent 只兑现了一半。
- **建议**：CLI/MCP 入口探测原生引擎可用性并自动转发（错误信息里给"如何切原生"的一行命令）；或 TS 侧实现 `brush` spec 的只读校验+排队的原生任务单。

### F3 `paintProcedural` 无视目标 alpha，整 rect 铺不透明噪点

- **现象**：grain 落在整画布（含透明背景）——透明 PNG 被灰噪点污染，叠 overlay 0.18 后全图发灰。只能靠 `setMaskSource` 活体蒙版（按源图层 alpha 采样）救回。
- **证据**：`src/ops.ts:2513`（case）+ 本试跑 `paint1.json` → 渲染对比（污染版 vs 蒙版修复版已存档 roguelike-build `docs/art/pilot/compo-paint/`）。
- **影响**：给**非矩形主体**上纹理是绘画最高频动作之一，当前默认行为是"静默污染"；`setMaskSource` 咒语无文档提示，agent 第一次必踩。
- **建议**：加 `alpha: 'preserve' | 'overwrite'`（默认 preserve：procedural 像素只落在目标既有 alpha 内）；最低限度在 op 注释/文档写明"非矩形主体须配 setMaskSource"。

## P1 —— 绘画质量与效率

### F4 无图片/纹理笔尖（38 条清单 #6）

- **证据**：`TipParams = {diameter, hardness}`（`src/paint/stroke.ts:16`）；全仓无图片笔尖。
- **缓解确认**：`strokePath tool:'stamp'` + `pattern` 图案章可无头用（本次未试，对位精度待评估）——是部分替代，不是等价物（无动态、无沿路径变形）。
- **影响**：划痕/拉丝/织物纹等"绘画感"表面只能多层堆叠模拟，op 数与迭代轮次 3-5 倍膨胀。
- **建议**：图片笔尖进 `TipParams`（tile/anchor/随路径旋转三件套优先）——对 agent 与人画师是同一份投入。

### F5 无 flow（流量）与 opacity 分离（#10）

- **证据**：opacity 是整笔上限（`stroke.ts` paint 路径）；全仓无 flow。GUI 文案声称有流量滑杆而代码未接线（paint-direction 清单已点名"超卖"）。
- **影响**：glaze/渐次堆积靠 N 条低透明笔画堆，笔画库体积与重放成本线性涨。
- **建议**：`flow` 进 dab 密度乘子（与 pressure/opacity 相乘语义），顺手修 GUI 文案超卖。

### F6 无 taper 出锋（#4）

- **证据**：全仓零 taper 代码。
- **影响**：装饰性一笔线（刀光/饰线收尾）需拆多段变宽路径模拟，op 数 3-4 倍。
- **建议**：`taper: {in, out}` 沿路径 ease 宽度，agent 侧即两个数字。

### F7 无笔刷预设系统（#11）

- **现象**：每条 strokePath 手拼全参数块；本试跑 37 op 中参数重复 25+ 次。
- **影响**：跨 op 风格一致靠纪律；manifest 体积膨胀。
- **建议**：预设库（命名引用）优先于 .abr 导入——strokes-as-data 下预设即数据，自然进 manifest。

## P2 —— 游戏资产管线的集成缺口（compo×rig 工作流）

### F8 笔画/图层的帧间搬运无工具

- **现象**：同一细节笔画集要在 rig 的每一帧复用（位移/微转跟随骨骼），当前只能外部脚本生成每帧的 op 批。
- **建议**：`transformStrokes`（平移/旋转作用于图层笔画记录）或 layer-group transform——与 v12 keyframes 时间维天然衔接。
- **注**：这条也可能是 roguelike 侧集成层自己写；放进来是因为"笔画即数据 × 骨骼动画"是 painting 方向的天然延伸场景。

### F9 procedural 家族文档缺口

- **现象**：`paintProcedural` 的 colorA/B alpha 语义、与目标像素的合成模式（source-over? 单独覆盖?）未记录；`setMaskSource` 作为"非矩形主体上纹理"的必需前置无任何文档提示。
- **建议**：paintProcedural/definePattern/stamp(pattern) 三处 op 注释补"透明主体工作流"配方（grain → setMaskSource → blend/opacity 三行样板）。

## 对照：本次验证成立、请勿回退的部分

- `strokePath` legacy 字段（tool/size/hardness/opacity/color/points）+ 笔刷引擎软边质量——甲缝/缠绕纹成品优于 Graphics 直绘
- `setMaskSource` 活体蒙版（v4）——本次救场核心，语义正确
- 校验报错的教育性（points 格式错误信息直接教了正确写法）
- validate→apply 原子性、探针（probe）+ 逐层开关 bisect 的可调试性

## 处置（2026-11-16 —— 已并入 paint-direction；P0 已落地）

P0 当日交付：F1/F2/F3/F9 已修复，闸门在 `test/paint-p0.test.ts`
（空白层一等公民、转发与 `apply` 路径逐字节一致、保 alpha 颗粒、
配方进手册——capabilities/headless-painting）。

每条发现都有 [paint-direction](paint-direction.md) 里的落地槽位；
**P0 因本报告而生**。脸部真实感线（Genesis 阶段③ / C5 厚涂品味闸门）
消化的是同一批 raise——一次引擎 raise 同时服务游戏资产画师、人类画师
和脸部管线。

- F1 → **P0.1** 空白绘画层 —— 已落地（op 自物化光栅；调用方零文件操作）
- F2 → **P0.2** 原生引擎转发 —— 已落地（`compo-rs paint-stroke`，与 `apply` 同一 v2 核心；逐字节一致）
- F3 → **P0.3** `paintProcedural` `alpha: 'preserve'` —— 已落地（默认 preserve）
- F4 → **P1.3** 笔尖模型 v2 —— Genesis 阶段③的质感笔刷语义就是这批工作
- F5 → **P1.2** 动力学通道（flow 按 PS 语义）
- F6 → **P1.2** 起收笔 taper
- F7 → **P3.2** 预设库 + `.abr`（笔画数据化之下，预设就是 manifest 数据）
- F8 → **P4.2** 部件局部坐标随变换；逐骨骼帧批处理可放 roguelike 集成层
- F9 → **P0.4** 透明主体配方 —— 已落地（capabilities/headless-painting 双语 + format.md op 行）
- 「验证可用」清单 → 回归守卫（不许回退清单）

## 复现

- 工程：`D:/work/_knight_compo/knight.compo`（1024×768，v13+，底图+4 绘画层）
- op 批：roguelike-build `docs/art/pilot/compo-paint/paint1.json`（37 op）
- 视觉证据：roguelike-build `docs/art/pilot/compo-paint/*.png` + `docs/art/绘制优先2.0管线.md` 六b节
