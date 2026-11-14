# photocraft 绘画深研 —— 参考已更新、引擎规格已读、移植计划（2026-11-14）

[English](photocraft-paint-study.md) | [中文](photocraft-paint-study.zh-CN.md)

[绘画方向](paint-direction.md)的后续：owner 问为什么握着 photocraft 参考
compo 还缺绘画能力，要求刷新参考并做一次完整研究、把它变成我们的能力。
本文记录刷新结果、研究结论、参考的诚实边界和移植计划。本文**修订**
paint-direction P1 的 parity 表述（见 §7.1）。

## 1. 为什么「有参考」≠「有能力」

三个原因，全部可查证：

1. **规范永远不会自己移植自己。** 常设规则把 photocraft 读作规范而非
   依赖；每一次移植都是一轮带闸门的成本（实现 + 测试 + 双语文档 +
   parity）。直到本周绘画都没有 charter，所以从来没有任何一轮排给它。
2. **战役范围把它排除在外，是 owner 的决定。** 2026-11-01 的 Rust 引擎
   战役明确限定「恰好当前能力、两个表面」（ROADMAP R7 收档引文：按当前
   已有能力下，完成出一个完美的产品）；2026-11-05 的方向决定让 oracle
   追逐收档、任务语料成为主线。笔刷深度不在任何一个范围内。
3. **时间线**：`crates/paint` 诞生于 **2026-09-30**（他们的提交
   `16941f719` "one-shot"），所以它一直在我们 2026-11-03 的快照里——
   在手边、没读过、没移植。缺口从来是排期，不是接触。

## 2. 刷新记录

`../photocraft-ref` 从 `d06ad7327`（2026-11-03 快照）更新到
`5b27ff6fe`（2026-11-14）：**11 天 2,108 个提交**，在 `main` 上（克隆
之前停在 detached HEAD，现在已跟踪 `origin/main`）。语料克隆
（`../photocraft-corpus`）按闸门钉在 `b2e1dcb`——未动。

窗口内绘画区域的变化（crates/paint：21 个文件，+1,195 行）：
catch-up-on-end 默认关（#11887）、喷枪积累速率 + 点击落 2 dab
（#11886）、涂抹工具 Mode 下拉（#12959）、笔画总步数上限 2²¹
（#11195）、采样笔尖逐行区间光栅化——大导入笔刷约快一倍、逐位不变
（#10010）、每笔画 dab 面积预算 + clip 矩形（perf/paint-stroke-budget）、
顺序 dab 工作副本预算在读区之前拒绝（#11070）、混色笔空层湿点击=
全强度 dab（#11944）、颜色替换 anti-alias off（#11917）、背景橡皮的
CMYK 墨值精度语义（#12352）。

## 3. `crates/paint` 是什么（已验证的可执行规范）

Rust，MIT/Apache-2.0，约 1.2 万行 + 钉住「实测 PS 单 dab」行为的约百测
`brush_tests.rs`。在他们架构里是 L2 层（纯算法 crate；依赖
geom/color/raster + serde/rustc-hash/rayon；有 wasm 串行路径）。关键
模型（file:line 指针都在兄弟仓 `photocraft-ref/crates/paint/src/`）：

- **StrokePoint** `{x, y, pressure, tilt_x, tilt_y, rotation, wheel,
  time}`（lib.rs:51-65）——笔即数据；**Dab** 携带 alpha(=flow)/opacity
  (上限)/angle/roundness/flip/color/depth/index（lib.rs:87-112）。
- **动力学 = 传感器→曲线→标量**（dynamics.rs）：每个参数
  （size/angle/roundness/opacity/flow/wet/mix/depth/count/前景-背景色）
  都是一个 `Dynamic{jitter, control, fade_steps, minimum, curve}`——
  control ∈ {Off, Fade, PenPressure, PenTilt, StylusWheel, Rotation,
  InitialDirection, Direction}，各自带单调三次 ResponseCurve
  （curve.rs，Fritsch–Carlson，≤16 点）。`pressure_size`/
  `pressure_opacity` 是 PS 两个勾选框的快捷方式。这正是 owner 第 1 条
  （逐通道开关 + 映射曲线）。
- **点→dab 管线**（DabGenerator，dynamics.rs:788-868）：平滑（拉线
  ≤100 px / 指数平滑带 16 ms 子步追赶 / catch-up-on-end 默认关 /
  随视图缩放；**姿势（压力/倾斜/旋转）随平滑位置一起走**，#5713）→
  Pose 覆盖 → PathWalker（距离间距、速度间距（Spacing 不勾时 8
  ms/dab）、喷枪时间步、aliased 像素网格带 8 连通补桥）→ DabBuilder
  （count 1..16、size/angle/roundness/flip/scatter/transfer/color/
  纹理深度逐 dab、Brush Projection + Tilt Scale 由倾斜驱动、逐 dab HSV
  色抖动）。分块不变性由构造保证（streaming 测试钉住）。
- **确定性 = 纯哈希**：每个随机值都是 SplitMix64 上
  `rand01(seed, dab_index, stream)`，20 个具名流（rng.rs:37-58）——
  分块无关、线程无关、可重放。seed = op 参数或 hash(points)
  （brush_cmds.rs:236-239）。
- **dab→像素**（render.rs）：稀疏 64×64 平铺的笔画缓冲（coverage +
  预乘本地通道色）；向 dab 的 opacity 上限积累 `nv = c + v·(ceil−c)`
  （**flow vs opacity 语义**）；笔画级遮罩（双重笔刷/纹理非逐 dab/
  **湿边作为整笔 depth 取 max**，#2088）在合成时应用；整个缓冲按笔画
  不透明度 × 选区一次合成。TipProfile 衰减 `soft_exp(u)=(1−u/64)⁶⁴`；
  **实测**的硬度→(r0, shoulder) 表来自 PS 27.11 单 dab（lib.rs:150-151）；
  采样笔尖走 mip 金字塔 + 逐行区间裁剪；小笔尖 4×4 亚像素面积采样；
  8-bit 抖动；aliased 铅笔像素网格路径。
- **预算**：MAX_STEPS_PER_STROKE 2²¹、每笔画 dab 面积 2³¹ px²
  （放不下的 dab 跳过不中止）、clip 矩形、顺序工作副本读前拒绝
  4 GiB——大画布的安全形状。
- **Live API**：push/finish + composite(pre, target, all|dirty) +
  `tail_preview` + `composite_live`（返回 damage + 尾巴矩形）+ 对称
  union pass（`union_max` 让轴上重叠 dab 共享一个不透明度上限）——
  编辑器需要的增量/live 机器。
- **混色笔**（mixer.rs）：reservoir/amount/pickup(load)/wet/mix/flow，
  64×64 tip 空间载荷，拾取率 0.25，耗尽 `amount ×= 1 − 0.08·(1−load)`，
  自动洗/装；**涂抹**（retouch.rs）携带缓冲 + 强度重拾 + 指纹涂色 +
  混合模式涂抹。
- **预设**（presets.rs）：4 组 × 30–40 个内置笔刷，笔尖和纹理**程序化
  生成**（procedural.rs：chalk/charcoal/spatter/bristle/rake/sponge/
  leaf/grass/star 笔尖；Noise/Canvas/Paper/Dots 图案）——仓库不带任何
  笔刷文件；预设就是普通 JSON（camelCase、serde 默认），`picked_over`
  + 12 个分区锁 = PS 的锁定分区行为。
- **对称**（symmetry.rs）：只有镜像轴（Vertical/Horizontal/Dual/
  Diagonal，可选中心 + 旋转，保姿势的 pass）——**没有径向**。我们的
  径向/曼陀罗需求要从 PS/Krita 取规范，不是 photocraft。
- **outline.rs**：绘画光标的笔尖轮廓（50% 覆盖轮廓 =
  `half_coverage_radius`——PS 的 "Normal" 光标环），采样笔尖重采样后
  走 marching squares。

**移植难度分层**（按他们的 import）：
自包含 → curve/rng/tile/brush 模型/presets/procedural/dynamics/
symmetry/outline/render-coverage；中耦合 → render 合成循环（需要
混合/格式）、mip_cache、retouch；重耦合 → mixer/replace/bg_erase
（拖入 CMYK/Lab 原生通道语义——compo 第一阶段只需要 RGB 侧）。

## 4. 诚实边界——photocraft 自己也没做完的

他们自己的工作清单（`docs/gaps.md` G4 + `docs/brush-parity.md` +
`docs/target-app-parity.md`）：广度约 90%，真实可用约 55%，剩
100–180 小时。以下是 open 的——所以不是已验证的规范：

- 延迟：大笔刷卡顿（#2619/#1994）、光标滞后（#2566/#1343）——性能
  预算 P13/P16/P33 全部超标；**90 个性能场景只有 3 个达标**。
- Windows：倾斜/旋转不可用（WM_POINTER 路径只读压力 + 笔杆旗标；
  WinTab 1.4 只服务 Ink-off 场景）、压感「跳」（#2046）、线宽阶梯
  （#1776）。
- 手感：插值/平滑与 PS 不一致（#2138/#2057）、软边衰减不一致
  （#2149/#1619）、笔尖旋转不跟随笔杆旋转（#1301）。
- 混色笔：拖动无实时结果（#3627/#2247）——他们最后一个 TOOL-213 项。
- Art History Brush partial（8/10 样式、无逐 dab 压力）；特殊笔尖
  （Erodible/Airbrush/Bristle）未深审（#1660）；对称 Wavy/Circle/
  Spiral/Radial/Mandala 缺（#2704）；无延时摄影（全仓零命中）；
  视频时间线约 0%。
- **移植时要核实的内部矛盾**：brush-parity.md 仍把图片笔尖
  （TOOL-213-12）和逐控件压力曲线（TOOL-213-11）列为 missing，而 CI
  生成的 scorecard 把两者标为 done（#3279/#3294）。scorecard 是权威；
  移植这几张票时对真实文件核实。

对移植的结论：**移植被钉住的行为（测试即 oracle），把他们 open 的
issue 当我们的风险清单，在 compo 自己的需求要求处越过他们**（例如
我们的 Windows Ink 输入管线工作从浏览器侧盖掉他们 #2046 一类的问题）。

## 5. agent 驱动面（compo P4 采纳什么）

`docs/control-protocol.md`（891 行）+ `crates/automation`（基于 rmcp
的 MCP）+ `crates/engine/src/cmd/brush_cmds.rs`：

- **双层驱动**：结构化命令（`engine.execute`，参数即文档）与模拟笔
  （`ui.pointer {events:[{kind, x, y, pressure?, tiltX?, tiltY?,
  rotation?}]}`）——且模拟笔与真笔走同一条 ToolEvent 路径（行为零
  分歧）。
- **引擎笔画命令**：`paint.stroke`/`paint.pencil`，点带
  `[x, y, pressure?, tiltX?, tiltY?, rotation?, timeMs?, wheel?]`，
  brush/preset 深合并，mode 含 behind/clear，seed，target
  pixels/mask/filterMask/quickMask/channel；每工具各记一把刷子；
  `tools.setBrush` 深合并；`paint.mixerBrush` 带可回放的 `mixerState`
  捕获。
- **seed 协议** = 确定性契约：seed 参数或 hash(points)；`LiveCommit`
  仅当（命令，文档 id/rev，seed，points，settings）五元组全匹配才
  采纳 live 渲染的像素——否则按同 seed 重渲、像素一致。这是
  预览==提交 且 重放==像素 的共同基石。compo 的 strokes-as-data
  （paint-direction §P1）直接并入这个模型。
- **录制 = journal**：笔画命令 `journal: true`；Actions 录制 = 拷贝
  可回放日志条目；因为 seed 协议，回放像素一致。（这是他们对第 35 条
  的答案；我们的第 34 条延时摄影经由 v12 时间线，依然是独有优势。）
- **超时语义**显式两型（`not run` vs `no reply`）、桥超时 55 s <
  服务端 60 s、编辑永不自动重发、读自动重试一次——与 compo 的 opId
  重放设计同构。
- **perf.strokeTrace**——每帧分阶段延迟行（moves/stroke/canvas/ui）
  带 p50/p95 摘要；我们 P1 延迟预算的测量仪器应当照这个形状造。

## 6. 插件系统（「插件包」问题的答案）

`crates/plugins` + `docs/plugins.md`：WASM（wasmi 解释器、沙箱：无
host imports/无文件/网络/时钟/随机，32 MiB 模块、512 MiB 内存、每次
调用 50M fuel + 60 秒、失败事务性）只实现 **`kind: "filter"`**——
插件是一个像素函数（`pc_filter(buf…)`），按 4 MiB band 并行、选区由
宿主混合。**v1 插件不能画笔画、不能注册工具、不能加面板**——所以
「photocraft 的插件包」不是绘画面、也不是他们笔刷引擎 agent 化的
原因；那是控制协议（§5）。compo 的结论：绘画方向不做插件系统；将来
若做滤镜插件系统，他们的 manifest/ABI/沙箱设计就是要抄的规范。

## 7. 本研究强制出的架构决定

### 7.1 一份 Rust 实现，wasm + native 双壳（修订 P1 的 parity 表述）

photocraft 的像素路径是 **f32 位精确**（`soft_exp` = 6 次平方、预乘
除法、抖动）——TS 重实现只能近似，新引擎的 TS+Rust 双源 parity 门
将是有界差而不是 0 差。compo 已经跨过一次这座桥：R6 之后原生引擎是
权威、编辑器优先原生（wasm 只是回退层）。采用的决定：**绘画引擎只写
一份，用 Rust（engine-rs）；编辑器经编译为 wasm 的同一份代码消费
（他们的 crates/paint 有串行 wasm 路径、CI 的 wasm 门禁覆盖 L0–L5）
或经原生 sidecar**；TS `stroke.ts` 冻结为 legacy 引擎，只服务**现存**
的圆+硬度语义。后果：paint-direction P1 的「TS+Rust 逐位一致」表述
改为「一份实现、两个壳、parity 由构造保证」；parity 仪器变为
(a) 他们的测试表重述为 compo 测试，(b) wasm-vs-native 位一致检查
（与今天 deep/timeline parity 的 harness 同型）。

### 7.2 两种墨水模型，不悄悄迁移

compo 现役 `stroke.ts` 是密度积分（coverage = 1−exp(−D)、整笔
opacity 上限）；photocraft/PS 是带上限的 coverage
（`nv = c + v·(ceil−c)`）。两者在自叠处肉眼可见地不同。规则：
**现存 `strokePath` 语义永不改变**（每张语料 case 和探针保持位稳定）；
新笔刷规格（动力学、笔尖、流量、混色）作为第二引擎落地、语义跟随
photocraft/PS；格式 v13 在 paint 记录上标注引擎家族。legacy 笔画在
legacy 引擎上重放；新笔画在新引擎上。

### 7.3 seed + LiveCommit 照单采纳

seed = 参数或 hash(points, brush)；抖动 = 纯 hash(seed, dab index,
stream)。manifest 里的笔画记录携带 seed，所以人手画的、agent 画的、
重放的笔画是同一个对象。LiveCommit 五元组匹配是编辑器预览==提交的
机制。

### 7.4 输入：浏览器路径先行，他们的 tablet crate 作原生地图

编辑器（WebView2/Chromium）：`getCoalescedEvents()` + PointerEvents 的
pressure/tilt 是 P1 管线（第 5 条）。Tauri 壳的未来原生路径映射到
`crates/tablet` 的发现：WM_POINTER 钩子补笔杆键/橡皮端旗标（winit 会
丢）、WinTab 1.4 双 packet 形状（pressure-only 设备不能读垃圾姿态）、
每帧样本队列 + 插值。我们的设备矩阵必须包含笔杆键/橡皮端检查——
他们的 #5364 说明这俩很脆。

## 8. 移植计划（票据切分，按依赖序）

第 0 张票先于一切：**拍板 7.1**（一份实现），然后按此序移植，每张票
以 §3 测试表的对应行重述为 compo 探针作闸门（photocraft 的测试 =
我们的验收仪器；实测 PS 表如 TIP_SHAPE 以数据随货发运）：

1. `rng` + `curve`（SplitMix64 流；Fritsch–Carlson 曲线）——极小、
   纯、一切依赖它。
2. `tile`（GrayTile/StoredTile/Mips/PatternImage/fast_floor）——笔尖
   存储 + 采样基座。
3. `brush` 模型 + `presets` + `procedural`（BrushSettings 树、serde
   camelCase、4 组内置程序化笔刷）——manifest 侧 v13 schema 草案从
   这里起。
4. `dynamics`（Smoother/PathWalker/DabBuilder/DualBuilder + 预算）——
   第 1–4、7、10 条；本票包含 strokePath v2 通道
   （`pressure/tiltX/tiltY/rotation/wheel/timeMs`）与 v13 笔画记录；
   编辑器输入管线（coalesced 事件）同票落地。
5. `render` coverage（CoverageMap/TipProfile/GeneralTip/预算/clip）——
   笔尖 + flow/opacity + 湿边 depth + noise + dither。
6. `StrokeRenderer` 合成（混合模式经 compo 自己的 27 模式表、erase/
   behind/锁定透明、选区、逐 dab 颜色）+ live API
   （composite_live/tail_preview/union pass）——编辑器的绘画层骑这层。
7. `symmetry`（4 种镜像；径向/曼陀罗另从 PS/Krita 立规范）+
   `outline`（光标环）。
8. `mip_cache` + `pattern_cache`（compo 可简化身份键）。
9. `retouch` 两种笔画形态 + `mixer`（先 RGB；CMYK/Lab 原生通道延后
   ——compo 今天没有原生通道绘画标的）——第 9、12 条生态。
10. `.abr` 导入（他们的 `crates/psd/src/abr.rs`）：先采样笔尖、后
    计算笔尖、最后纹理/双重 descriptor；用本机真实笔刷集 + CC0 集
    验证。
11. P2/P3 余项按 paint-direction（带间隙闭合的油漆桶、锁定透明、快速
    蒙版、色彩 UI、视图翻转、参考窗口、矢量宽度、透视网格）——
    photocraft 对其中一些给部分规范（他们的 `paint.bucket`、Quick
    Mask 绘画 BUG-207-5），手感仍以 PS 为师。

必须**没有**他们的规范也要建的项（他们也没有）：径向/曼陀罗对称、
延时摄影（我们的：v12 时间线走笔画记录）、透视消失点尺、HSV 色轮
UI、悬浮参考窗、矢量逐节点宽度、间隙闭合油漆桶。他们的 open 手感
issue（§4）是我们的质量线，不是我们的天花板。

## 9. 仪器策略

- 他们约百测的 `brush_tests.rs` + 各模块测试文件 1:1 翻译进 compo 的
  Rust 测试套件（移植必须通过重述在 compo 类型上的他们的断言，从
  `the_tip_matches_photoshops_measured_dabs` 开始）。
- compo 侧新增：wasm-vs-native 位一致；strokePath v2 探针（固定合成
  笔画带压力坡 → 探针宽/流量曲线）；人手笔画导出 → 重放逐字节一致；
  设备矩阵（Wacom/绘王/XP-Pen 在 Windows Ink 下：压力坡、倾斜、笔杆
  键、橡皮端、脚本化快笔的丢点数）；分阶段延迟 trace
  （perf.strokeTrace 的形状）带首 stamp 预算。
- 端到端闸门沿用 paint-direction 的定义：一张真实原画任务卡，人手在
  编辑器里画完，agent 重放到逐位一致的完成稿。
