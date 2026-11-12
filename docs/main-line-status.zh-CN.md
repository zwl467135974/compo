# 主线状态——三本台账（2026-11-05）

[English](main-line-status.md) | [中文](main-line-status.zh-CN.md)

写给任意一台机器一眼看齐。[方向决策](ROADMAP.md)（2026-11-05）定调：
**PS 是老师不是目标**——oracle 残差留档封存，258 语料是回归门，
**任务语料计划（Phase 1）是主线**。

## 1. 已完成（两台机器，最近一轮）

| 项 | 位置 |
|---|---|
| 方向决策落地；oracle 追击留档封存 | ROADMAP 2026-11-05 |
| 任务语料 Phase 1 试点：**ecom-001 白底主图**——任务卡 + 素材 + agent 运行 + probe 验收，**PASS 6/6** | `cases/task-pilot/ecom-001/` |
| **.atn** 解析器 + 事件→op 映射 + CLI（播放子集；不支持的动作响亮报错） | commit 5721b26 |
| **denoise-nlm**（减少杂色）：NLM 调整类型 + 编辑器菜单 + 精确 parity 门 | commit d63b771 |
| 性能批次 2a——**取消预算**（≤44 ms；实测 26 ms Rust / 63 ms TS），MCP 双端，CLI Ctrl+C | commit 95d6b27 |
| 性能批次 2b——**解码一次缓存**（双引擎）+ **临时缓冲池** | commits 14656e5, 8b0f4d4 |
| 性能批次 2c——**zstd 工作区**（`compo pack/unpack`，字节精确往返） | commit 06c7aba |
| gitee 配额轮：仓库重建，大素材外移出库 | commit dab64c2 |
| 本机同日：两个被堵的 D1 文件**导入渲染全链路跑通**（五个语料碰不到的读取修复），渐变描边图层效果接通（`effects.stroke.gradient`），基线 消除星星 21.50/p98 91 · 弹窗 2.41/p98 2；残差按方向决策**留档封存** | commit b180f5a，`scripts/real-native.ts` |

## 2. 已定义、未完成

- **任务语料 Phase 1 只有 1 张卡。** 既定推荐方向：电商设计 + 人像精修；
  职业地图排序：电商主图 100 / 直通车推广图 80 / 人像影楼 75 / App 截图
  75。既定规则：任务卡**不带材料与验收仪就不算落地**。
- Phase 2（全地图铺开）与 Phase 3（常驻飞轮）已定义，未开始。
- **审美类验收器**（人像精修的"自然不自然"）——点名未解问题；Phase 1
  内必须定下代理指标。
- 语料目录布局、素材授权标注、每张卡的"完成"阈值——Phase 0 排期，
  未答。
- **.asl 样式库**（batch 2 收尾）：容器 + 键布局已设计；读取器尚未
  实现——验收仪已到手：安装目录自带 **Abstract Styles.asl**（真
  PS 字节）在 `Presets/Styles/`。
- **.atn 回环验收：完成（2026-11-05，本机）。** 根因在我们而不在 PS：
  `readValue` 消费了值的 OSType 后，`readValueModern` 又多读 4 字节当
  自己的 OSType——每个现代描述子值偏 4 字节。已修（OSType 只消费一次
  并透传）。验收：全部 9 个 PS 自带预设动作集
  （`Presets/Actions/*.atn`，Adobe 自己写出器的产物——机器本地，不入库）
  干净解析，外加 photocraft 的 7 个合成夹具与我们构建的 v16 夹具，
  回归门 = `test/atn.test.ts`。
- 明确推迟：photocraft 式 job 模型（`wait:false` + jobs.list/cancel——
  Phase B，等 UI 需要进度条）。

## 3. 需要 Photoshop 的（或要我们自己造的）

**A. 等 Photoshop 应用产出的：**

| 项 | 需要什么 | 机器 |
|---|---|---|
| .asl 样式库验证 | 真 PS 字节——**已到手**：安装目录 `Presets/Styles/Abstract Styles.asl` | **本机** |
| .atn 回环验收 | **完成**——PS 自带的 `Presets/Actions/*.atn` 就是 Adobe 写出器的产物，9 个全部解析 | **本机** |
| 真文件取证（重存裁决、artist 探针文件——如 32-bit 色调语义的多饱和度探针） | PS COM 自动化 | **本机**（消除星星/弹窗/卡牌数字 的重存已跑通） |
| 任务卡的**真实素材库**（真实 RAW / 多层 PSD 交付物） | 教程挖掘 + 素材收集 | 任意 |

**B. 要我们自己造的能力缺口（参考调研清单，已更新）：**
已落地——.atn 解析、denoise-nlm、取消预算、zstd 打包、解码一次，以及
（2026-11-06）**模糊族**（Field Blur 钉点 / Tilt-Shift / Radial
spin+zoom）、**半调图案**、**Content-Aware Scale**（接缝雕刻，
`contentAwareScale` op，双引擎烘焙逐字节一致）与**体积光**（
lens-effects 第 6 光学件——godrays 朝画面自身光源行进，自动取源或
固定锚点）。陈旧行更正：**路径文字 / 区域文字**引擎侧早已存在
（`TextSpec.path` 折线 + `boxW`/`boxH` 段落框，含布局测试）。
随后 2026-11-06 的能力缺口清扫收掉清单上其余可造项：**R7 深度不
对称**（四个浮点直取色彩内核镜像到 TS，deep parity 16/16）、
**Content-Aware Move**（区域贴到目的地、源洞先做内容识别填充——
ops parity 逐字节一致）、**智能对象原件**（PSD 导入不再丢弃内嵌
原件；真 psd-tools 样本验收）、**DPX**（网上找的 OpenImageIO-images
真 Nuke 扫描作验收仪，FFmpeg 提取真值），以及**笔刷家族**（图案
图章——文档网格平铺带 PS 的"对齐"；艺术历史门——stamp+容差只在
当前像素与源差异超阈处落笔；背景橡皮擦——边缘感知擦除带连通与
保护前景色；编辑器侧橡皮擦工具与艺术历史容差已接线；双引擎逐字
节一致，行为测试 test/brush-family.test.ts）。行为测试 test/brush-family.test.ts）。图案图章的编辑器工具当日落地
（pattern-stamp.ts——选项栏从项目资产选瓦片，带"对齐"与混合模式；
瓦片网格与 op 一致，编辑器笔画与 agent op 铺同一网格；PS 的
编辑→定义图案快照归后续 UI 批次）；背景橡皮擦与艺术历史容差随缺口 I
本身落地。PS 艺术历史的程式化笔触风格仍属交互美学，不进无头原语——
该注记保留。
架构积压以最便宜也最承重的件开局：**逐滤镜基准**
（scripts/bench-filters.ts + docs/benchmarks.md，中英双份）——全部调整
内核与算子内核在同一张确定性 4MP 测试板上量测，中位数记作预算。首跑
就给性能积压排了序：点类劈成 LUT 查表（每 4MP 6–17ms）与浮点数学
色彩类（1.5–5.5s）两档、相距约 300 倍；空间类由 denoise-nlm（14s）
与 rgb-split（5.5s）领跑；contentAwareScale 按设计超线性（≈0.7 缝/秒）。
预算策略：同类机器超 25% 即性能缺陷。
仍开放——**搁置待真验收仪**（.atn 的教训：自己写的字节只证明写者）：
**专色通道**与更完整的智能对象 PSD（Cylinder warp）（PS 机器产出
真文件）、**IFF + 旧 Cineon V2**（checker.cin 无处可解；需可解的
真 .cin）。run8 族已于 2026-11-06 全数收口（五轮，deep parity 26/26——深走查上
每种调整类都是浮点直取）；更广的 opt-in GPU 面仍是架构积压。

## 3.5 语料方法修正 + 跨机器工作队列（老板，2026-11-09）

**语料方法修正。** 任务语料阶段机飞轮（2026-11-07 的十卡广度跑）作为
方法**退役**——老板裁决：不够严格。产出物留作证据（记分板、技能笔记、
CMYK 端到端），但常设的语料方法是**方向 #2 开出的方向深度研究路线**：
逐方向先做深度研究文档（任务清单 → 规格摘要 → 材料计划）→ 带声明式
规格验收仪的卡片 → 一次一个方向、做到完。语料方向与引擎实现是**两条
独立轨道**——语料验证引擎，不驱动引擎的队列。

**工作队列为什么写在这里。** 会话级的待办清单不跨机器同步；仓库同步。
在一台机器上定下的事项必须落进本账目，否则另一台永远看不到。下面的
队列就是常设的跨机器工作清单——任一台机器认领条目、设计、带门落地、
勾掉该行。

## 4. 主线下一步

**轨道 A——语料方向**（独立轨道，见 §3.5）：方向 #2 大促/活动页在
PS 机器的飞轮上进行中（T01 2/2 PASS；T02–T07 排队）。新方向按职业
地图顺序开，每张先出深度研究文档。

**轨道 B——引擎能力**（两台机器皆可；每项带门落地并记 ROADMAP 一轮）：

| # | 事项 | 仪器 / 规格 | 待决设计问题 |
|---|---|---|---|
| B1 | **✅ 专色通道读取器**（2026-11-09） | 仪器：`materials/spot-channels/` | 已落地 —— `manifest.spotChannels: [{ name, file }]`（可加），灰度资产 `images/spot-N.png`，双引擎 parity 一致；v1 保留数据，合成绘制为后续；名字取自资源 1006（Pascal 串） |
| B2 | **✅ Cylinder/自定义变形网格读取器——已落地（2026-11-09，导入即烘焙；TS 侧）** | 仪器：`materials/smart-objects-rich/smart-probe-cylinder.psd` | 已解码：网格骑在图层的 SoLd 描述符里（tagged 块；数据 = 'soLD' + 版本 4 + VersionedDescriptor 16）——条目 Idnt/placed TEXT、……、Trnf VlLs 8 个 double（放置四边形）、warp Objc → warpStyle=warpCustom、bounds（classFloatRect）、customEnvelopeWarp → meshPoints ObAr（前缀 16 + 描述符类 customEnvelopeWarp），含 **Hrzn + Vrtc UnFl[#Pxl] 各 16 个**（4×4 网格按两个平面、行主序、文档像素；角点 (84,92)(355,48)(383,273)(84,273)）。关键：ag-psd 对变形智能对象**整个丢层**（合成回退）——这类文件的导入走 readPsdPlanes（两条记录都解析：背景全画布 + warp-source 335×189 带 alpha）。设计：导入即烘焙（把记录的像素做网格变形烘进 bounds，transform = bounds，smartSource 取自 lnk2） |
| B3 | **✅ probe 渲染缓存 + 稀疏求值——已落地（2026-11-09）** | 内容键控合成（manifest 字节 + 渲染输入戳 → sha256）：MCP 会话进程内 memo，CLI 一次性进程裸 RGBA sidecar（≥1 MP，1 GB FIFO）；图层栈无空间核且无深色资产时稀疏区域合成（蒙版组拒绝——蒙版拉伸是画布相对量） | 先建基准兑现：冷全渲染 72/261 ms（含 sidecar 写）、稀疏 14 ms、memo 命中 ~5 ms、sidecar 16-19 ms——预算在 docs/benchmarks.md；test/probe-cache.test.ts 5/5（跨路径位精确、修订版变化、拒绝规则） |
| B4 | **✅ 稀疏栅格读——已落地（2026-11-09）；scratch/流式 IO 留积压** | 需求来自 B3 的文档化缺口：深色 probe 没有区域模式。审计表明平移无需改走查（全部画布相对几何都在拒绝集内），深色分支经区域平移的 manifest 原样过 composeDeep | deepcompose.ts 零 diff（Rust 镜像未动）；bench `stress deep`：decodePng16 ≈1.1 s 记录在案的深色瓶颈、composeDeep 382 ms、稀疏分层 22.9 ms（热解码）/ 1.17 ms（memo）；预算在 docs/benchmarks.md；测试 7/7 |



（2026-11-05 的机器分工——PS 依赖项归 PS 机器、其余归另一台——使命
已完成：货架 2026-11-07 清空，上面的队列已与机器无关。轨道 A 的飞轮
在 PS 机器上跑；轨道 B 两台皆可。）

## 5. 现存开放集（2026-11-09 老板全面复审）

老板的整体需求复审清掉了过期账目，钉住了现状：

- **R7 结案**：PSD 神谕攻坚止于 **223/258**——完结，不再投入。该门
  降级为**回归底线**（未来效果工作不得低于 223）。ROADMAP 的 R7 条目
  已记。
- **轨道 A 继续**，作为单独一条能力线（深研路线法，§3.5）：方向 #2
  在 PS 机器飞轮上（T01 PASS，T02–T07 排队）。
- **性能杠杆（需求驱动，不排期）**：decodePng16 ≈1.1 秒/幅大 16-bit
  资产——已记录的深色瓶颈（每次冷深色 probe 都要付）；scratch/流式
  IO——B4 尾巴。两条都是工作负载开口当天开工。
- **能力差距清单已关闭（2026-11-11 复核）**——2026-11-09 复核所列
  每一项都在引擎队列批 1–3 与本轮落地：Dissolve/深色/浅色（27/27
  模式）、混合颜色带（`blendIf`）、图层样式**创作**（writeAsl +
  exportStyles，PS 23.0 面板真机验证）、色彩范围 op、cleanMatte 的
  GUI 入口、高低频、亮度蒙版人体工学、计算/应用图像、笔刷动态、
  波浪、操控变形（op + 编辑器图钉工具）。ps-techniques.md 的表已刷新。
  三个小剩余项当天（2026-11-11）落地：`definePattern`（op + 编辑菜单
  入口）、`setMask { subject }`（PS 选择主体 op 化）、`iris-blur`
  （模糊画廊光圈模糊调整层）——且五个需求驱动项（老板准，2026-11-11）
  已突破落地：decodePng16 重建 + 行级部分解码与稀疏 probe 接线
  （b699fba）、Select-and-Mask 精修工作区对话框（纯 refine-mask 链之
  上，a32b1d8）、主体会话（threshold/feather/add/subtract，25bdb9b）、
  模糊画廊散景核（峰值通道高光选择、全模糊扩散、局部占比落点，
  4fb0b37）。**需求驱动积压清空**——②的驱动、不进队列：摩擦清单的
  未来输入是②第二步（真人试点）。
  **战斗帧生产实战差距清单（z-decompose、轮廓约束补洞、结构感知
  精修、部件库、像素画收尾）从引擎队列移除（老板，2026-11-09）：
  战役已旧，多项已落地或被超越（色彩键闭为 `setMask keyColor`），
  其余归语料训练计划（轨道 A）——哪个方向需要，就由它作为自己的
  验收驱动 op 拉出来。**
- **三条战略线——① 已决策，②③ 已分析、待老板发令：**
  ① **创作：2026-11-09 决策——生成线退役。**抽卡式工作流不是路线，
  且前沿正沿着这条路持续变强（GPT image 2.6 已能直接出 GIF；成本
  一旦下降，内嵌生成毫无意义）。最终路线 = **代码绘制图画与动画**
  ——经 op 表面、笔刷族与动画时间线做确定性、可重放、可 probe 验收
  的创作；前沿模型成本曲线保持观察，不做任何生成规划。
  ② 桌面端采用门——先 agent 驱动真实任务过 GUI，再真美工试点，
  唯一验收是"放没放下 PS"；摩擦清单驱动触感广度工作（笔刷动态等）。
  **排序（老板，2026-11-09）：②③ 都等上面能力清单做完再做——先把
  前面的做完，这道门才有意义。闸门条件已到达（2026-11-11）：能力
  清单已关闭——启动 ②（agent 驱动真实任务过 GUI、播下摩擦清单）是
  老板的下一个 go/no-go。**

  **② 第一步已启动（老板准，2026-11-11）：agent 驱动真实任务过 GUI
  在自研 UI 任务套件上全量跑通——首轮 15/27，终轮 27/27 USABLE。**
  本轮抓到引擎侧测试永远看不见的缺陷：浏览器里 psb 导入全坏
  （`process is not defined`——src/psd.ts + src/atn.ts 的
  COMPO_PO_DEBUG/COMPO_ATN_TRACE 调试守卫，均已改 `typeof process`
  守卫）；另有一项环境项（vite 预打包缓存陈旧 → pdfjs 动态 import
  404 → 重启 dev server 即愈）和三处套件手势陈旧（裸 Enter →
  IME 安全的 Ctrl+Enter 提交；双击名字 → 双击缩略图开编辑器）。
  docs/ui-task-suite.md（+zh）记录本轮；摩擦清单本轮无新增交互
  缺口——修图/美工/设计三行业常用流程界面全走通；下一批摩擦输入
  来自②第二步：真人试点。
  ③ 水平收口——顶尖修图师验收标准编码为 probe 指标+视觉闸门；
  折入轨道 A 各方向的验收仪器。


## 2026-11-07 中途记录——32-bit 探针：生成器两轮深入，读回不一致，暂停

PS 机器开动了 PS 侧最后一项：封存 32 位三小件的 artist 探针文件（COM
生成 720×720 的 32-bit 文档，10×5 饱和度阶梯色块阵列，每种调整一张
——selective / BW / photo filter——带最大兼容存储）。状态：

- **已生成**：probe-selective.psd + probe-bw.psd + probe-photo.psd
  （scratch/ps-probes/，各约 6.2 MB，不入库）。生成器
  （`make-probe.jsx` + `ps-probe.ps1`）可用；踩过的坑都记录在文件里
  （一个挂着的模态对话框会卡死整个 COM 会话——每轮之间杀
  Photoshop；全程 DialogModes.NO）。
- **问题**：存出来的文件所有读取器都读不对——ag-psd 和我们自己的
  plane walker 看到全 117 灰的合成、0 条图层记录；psd-tools 也一样
  （118 灰、0 图层）。32-bit + 最大兼容的存储显然没有可读合成，生成
  器的调整层也没在往返中幸存。flatten-before-save 变体停在中途
  （selective/bw 已重生成，photo 没跑完——COM 运行被取消）。
- **下次会话从这里接**：验证 flatten 变体实际存了什么（图层段带栅格
  吗？调整层能熬过 32 位拼合吗？）；如果 PSD 路线仍然不可读，把真值
  通道换成 TIFF/PSB 导出，或干脆用 PS 自己的 COM 像素抓取
  （artLayer 直读/histogram API）代替存储文件。

## 2026-11-07 (2)——Computer Use 会话：探针问题被"负结果"回答

用 ZCode 的 Computer Use SDK（可达性树 + 截图 + 鼠标）驱动 Photoshop
2022，最后一步由老板亲手操作，32-bit 探针问题就此定案：

- **PS 2022 无法在 32 位文档上创建这些调整层。** RGB/32 下
  图层›新建调整图层 子菜单只剩填充层；面板按钮的调整菜单里 黑白 置灰；
  8→32 位模式转换会**静默丢弃**已有调整层（实测：图层从栈里消失）。
  此前"成功"创建的黑白层实际落在 8-bit 状态。
- 所以语料 rgb32 文件的调整记录出自别的版本/流程，**装机的 PS 写不出
  新的 artist 探针文件**。探针计划就此封存。
- **语料文件本身就是真值**（探针想加的东西它已经带了）：每张 rgb32
  文件 = 内容 + 调整记录 + PS 自己的调整后合成。下一步：从语料三件套
  逐区域解码"调整前 vs 调整后"，把 clamp/blend 公式拟合进引擎内核
  （封存的 4.38/4.22/2.98 残差）。
- Computer Use 会话备忘：PS 自绘菜单不理 AXPress（键盘 Alt+助记符可
  行；面板按钮菜单能开但最底项在截取栅格边缘——用 `elements()` 的
  元素索引点，树里有精确屏幕坐标）；一个挂着模态框会卡死整条 COM
  通道（每轮之间杀 Photoshop）。

## 2026-11-07 (3)——32-bit 语义拟合开张：完整数据集落地

封存三小件的残差是**编码域里的真实内核差距**，不是线性合成假象
（ag-psd 的 oracle 画布已做转换；逐块验证：PS 存的线性合成经 sRGB 编码
后与原图逐位吻合）。逐区域拟合数据集完成，存于
`scratch/fit32/rgb32-fit.json`（可再生成：每张文件 compo-rs 导入+渲染，
再手工解码存储合成的 float32 平面并 sRGB 编码——每文件 196 个区域，
各带 原图 / PS 期望 / 我们的输出）：

- **selective-color**（relative；reds C−30 M+10；blues C+20 M−20 K+5）：
  整图 Δ **2.087**。蓝色渐变行隔离出纯 blues-band 响应：PS 把 B 从 255
  拉低 `(255−g)·0.0246`（K+5 作用于 CMYK 分解，不是简单乘法——我们的
  内核 B 保持 255 不动）；G 通道整条梯度比我们高 3–7。
- **black-white-tint**：整图 Δ **3.463**（权重 40/60/40/60/20/80
  + 色相 35°/强度 25% 色调）。
- **photo-filter**（色 246,194,0、密度 40%、保留明度 ON）：
  整图 Δ **1.742**。

下次会话：对照这些表格拟合 band-membership/CMYK 分解/次序模型（有界
数值工作——纯带响应已被渐变行隔离），移植进内核，重测三小件
（4.38/4.22/2.98）。

## 2026-11-07 (4)——拟合数据集 + 模型运行器入库

`materials/fit32/` 现以受跟踪文件承载三小件的带语义拟合：
`rgb32-fit.json`（逐区域表）+ `fit-model.py`（模型空间运行器）+ 写明
手工拟合负结果与缺失结构环节（band membership 沿梯度从 blue 向 cyan
衰减——朴素模型恰好都死在这里）的 README。有界拟合两台机器都能跑；
下次会话的第一个动作。

## 2026-11-07 (5)——32-bit 存储编码器就是纯 sRGB；拟合转入线性空间

对 100 级灰阶扫描做最小二乘：scale **1.0016 ≈ 1.0**——PS 的 32-bit 合成
就是线性值的 sRGB 编码，与渲染管线同一条曲线。残差只剩内核的线性数学。
线性域对照表（两边都过 srgb_lin）已入 `materials/fit32/README.md`：BW
几乎已对（线性 0.3–1.9）；photo-filter 结构一致、差在保留明度公式
（蓝行 R：32.6 vs 24.4）；selective 的蓝梯度显示我们的内核把 B 裁到 1.0
而 PS 读 0.945–0.99（K+5 作用于 CMYK 分解、不裁剪），橙块 reds band
线性 ΔR 25。下次会话在线性空间拟合。

## 2026-11-07 (6)——三小件残差根因落定：输出编码约定（2.2 vs sRGB）

内核在线性空间与 Photoshop 一致——残差是**输出编码约定**。我们的
deep/32-bit 管线全程走纯 2.2 对（pixels_to_rgba8/16 的 `powf(1/2.2)`、
view_to_lin/lin_to_view）；Photoshop 存储的合成是 **sRGB 编码**线性值
（fit32 的编码器拟合）。两条曲线在暗部差 ±20/255、中间调交叉——这也
解释了 14 个 rgb32 文件为何 11 个通过（内容没暴露差距）。

**实测**：把我们的渲染从 2.2 重编码为 sRGB（内核零改动），编码域残差
selective 1.902 → **0.873**、photo-filter 2.296 → **1.166**；
BW 8.714 → 7.823（其剩余按线性表是内核数学）。

**修复**（下次会话，双引擎同步）：把 deep/32-bit 编码约定在三条腿上
（导入暂存、内核解码/编码对、渲染输出）从 2.2 翻到 sRGB 分段，TS 镜像
保持 deep parity 绿，并验证 11 个已通过的 rgb32 文件与 deep16 门不回归
（deep16 的 2.2 约定喂的是自洽的 parity 夹具集，随翻转整体移动）。

## 2026-11-07 (7)——约定翻转尝试：仅终端形式已回退；完整三腿翻转是正解

仅终端输出的 LUT（渲染输出处 2.2→sRGB）已试并**回退**：语料门 223 →
221（三件套 oracle 数字变差，尽管区域均值改善）。失败根因："终端等价"
论证忽略了 8-bit 暂存量化——暂存 PNG 的量化误差是曲线依赖的（sRGB 在
暗部分辨率更高），所以暂存腿是**承重墙**，翻转必须三条腿一起动（暂存
编码、内核解码/编码对、输出），双引擎，用 ctx.linear/linear:true 门控，
让 8/16-bit 语料验证过的 2.2 语义原地不动。

尝试的收获（全部记入 materials/fit32/README.md）：
- 灰阶扫描仅靠编码修复（翻转后零差）——传递函数识别**确认**；
- 剩余色度差距是内核的线性数学（photo-filter 保留明度公式：蓝行
  R 差 10–12；selective 的 reds band），与线性表一致；
- round-1 模型搜索：对角-XYZ 形式不可能抬升 R（已证明）——photo-filter
  的保留明度是非教科书形式；PS 的保留明度并不精确保 Y（白入 →
  Y_out 0.9512）；
- photocraft 参照测试写明：32-bit 滤镜色直接按线性值读、结果**不裁剪**
  （>1/<0）、32-bit 保亮度 Y——内核工作的移植锚点。

下次会话：ctx.linear（Rust）/ linear:true（TS）门控的完整三腿翻转，
然后线性空间的内核拟合（photo-filter 明度公式、selective 带模型），
语料 + deep parity 作回归观察。

## 2026-11-07 (8)——三腿翻转已建成并实测；存储 = 原始线性；门的 oracle 读取器是剩下的混合层

完整三腿翻转**已建成**（Rust：暂存 F32 分支 → srgb_encoded；全部 deep
浮点内核的解码/编码经 `d_decode/d_encode(linear)` 从 DeepCtx.linear 穿
旗；32-bit 曝光臂）。按 fit32 表 + 基底色匹配实测：selective
**4.38 级 → 0.413**、photo-filter → **0.826**、BW → **2.191**（其剩余
= 黑处的色调 floor，(0,0,0) 上 Δ65）。**内核的线性数学对照 Photoshop
的原始合成验证正确。**

但语料门随翻转 223 → 210——追查落到最后一块：合成段存的是**原始线性
值、无编码**（我们的线性结果直接吻合 C_raw），而门的 oracle 读取器
（ag-psd 的 32-bit canvas）带自己的显示变换、**暗部提升**——最暗灰阶
读数比纯 sRGB-enc 高 5–8，正是 2.2 的特征。oracle 是分段式显示变换
而非纯 sRGB——所以纯 sRGB 翻转过不了门，三小件的历史"残差"有相当
部分是 oracle 读取器假象叠在约定差之上。

状态：翻转在工作树**暂存**（`three-leg flip WIP`），推送的树绿在
223/258。下次会话与老板定：(a) 采纳翻转 + 在 harness 里对齐 oracle
读取器的显示变换（分段式）——语义上诚实的终局；或 (b) 保留 2.2 并把
三小件残差记录为 oracle 读取器假象。fit32 表 + 本地图两条路都够用。

## 2026-11-07 (9)——老板决定：方案 B；PS 依赖货架全面清点

**采纳方案 B**：保留 2.2 深管约定；32-bit 三小件的残差记录为
**oracle 读取器假象**（ag-psd 的 32-bit canvas 显示变换）叠在约定差上
——内核的线性数学对照 Photoshop 原始合成验证正确（fit32 表）。暂存的
翻转留在 stash 里备未来 harness 变换终局；推送的树绿。

**PS 依赖货架全清单**（能力清单的搁置行，全面清点）：

| 项 | 需要 PS 产什么 | 机器 |
|---|---|---|
| **专色通道**（PSD/TIFF 附加采样） | 带 spot channel 的真 PS 文件 | 本机（PS + COM） |
| **富智能对象**（Cylinder warp、非 PNG 内嵌原图） | 带 warp 的 PS 智能对象文件 | 本机 |
| **IFF / 老 Cineon V2** | 真 .cin 可解码文件（PS 无法导出；像 DPX 夹具一样从 web/胶片工具来） | web |
| 编辑→定义图案 快照 | 参考图案（素材性质，不阻塞） | 本机 |

本轮已解决：.asl（读取器落地）、.atn（验收完成）、32-bit 三小件
（按方案 B 记录）。艺术历史画笔的风格化笔触按设计继续封存（交互
美学，非 headless 原语）。

## 2026-11-07 (10)——PS 取证仪器落地：专色通道 + 非 PNG 智能对象

PS 机器的取证运行产出剩余两份验收仪：

- **`materials/spot-channels/`** — `spot-probe.psd`（5 通道 = RGB + 2 专色：
  "SPOT GREEN" 100% 深浅度带 50% 密度块与全密度块；"SPOT AMBER" 60%
  深浅度带全密度横带）与 `spot-probe.tiff`（**SamplesPerPixel 5、
  ExtraSamples×2**）。字节级验证：PSD 头通道数、TIFF 的 ExtraSamples 标签。
  专色通道读取器的真值，双格式齐备。
- **`materials/smart-objects-rich/`** — `smart-probe-jpg.psd`：置入的智能
  对象，**内嵌原图为 JPEG 字节**（基础 psd-tools 夹具没覆盖的非 PNG 情形）。
  **Cylinder warp 变体留待**：AM warp 键在此构建上被拒；4 次 UI 点击
  （编辑 → 变换 → 变形 → 圆柱 → 保存）或 ScriptingListener 录制即可补全。

本轮后 PS 依赖货架：只剩 Cylinder-warp 变体 + web 来源的 .cin。
两份仪器均带私有仓库政策 README。

## 2026-11-07 (11)——WARP 仪器落地；PS 依赖货架清空

老板亲手操作的变形补齐了富智能对象仪器：`smart-probe-cylinder.psd`
携带 `warpStyle = warpCustom` + **`customEnvelope → meshPoints`（4×4
warp 网格 ObAr）** + bounds + `lnk2/liFD`——Cylinder/自定义 warp 网格
解析器要读的全部结构。过程中的发现：**置入嵌入对象路径在此 PS 构建
上三次丢失智能身份**（置入 → 变形 → 保存 = 像素层），而图层的
**转换为智能对象**路径保住了——读取器工作的文件经转换路线产生。

**PS 依赖货架清空**：.asl ✅、.atn ✅、32-bit 三小件 ✅（方案 B）、
专色通道 ✅、富智能对象（非 PNG 原图 + 自定义 warp 网格）✅。唯一
未关的行是 web 来源的 `.cin`（老 Cineon V2）——与 PS 无关。读取器
实现对两台机器均已解锁（对着入库的验收仪）。

## 2026-11-09 (2)——货架复审：一句过期判词、一个真实缺口，当小时闭合

老板问 PS 依赖货架是否还有项（PS 机器汇报已做完）。对着仓库而非会话
记忆复审：台账是对的——2026-11-07 (11) 已宣布货架全空（专色 + 圆柱
warp 仪器落地，B1/B2 又把两个读取器压在仪器上），B4 轮收尾语"PS 依赖
项等 PS 机器"是过期的会话记忆，正是本台账要防的失误模式。照实记录。

但复审也翻出一个"货架全空"判词盖住的真线头：**`smart-probe-jpg.psd`
根本没有智能对象**——字节扫描无 `lnk2`/`liFD`/`soLD`，ag-psd 读出两层
普通像素层，所谓"JPEG 内嵌原件"只是元数据块里的孤儿字节。该文件走
置入路线（早于转换路线的发现），吃到了已记录的 PS 构建身份丢失；其
仪器描述过期。所以"非 PNG 内嵌原件"这条腿既没有有效仪器，读取器也
真的只 stage PNG 原件（jpg/webp 分支只是注释，从未是代码）。

当小时处理：staging 改按文件自身 mime 键控（SMART_ORIGINAL_MIME——
png/jpg/jpeg/webp，`images/<id>.original.<ext>` 保留扩展名，mime 标错
的 dataUrl 会在下游解码失败），验收改骑 test/psd-import.test.ts 里的
合成 lnk2+SoLd JPEG 往返（writePsd 产块；staged 字节与链接原件逐字节
相等；9/9）。真仪器重开为一个 PS 机器点击（置入 JPEG → 转换为智能
对象，走转换路线）——materials/smart-objects-rich/README（双语合一）
已注明，不阻塞任何已发运能力。货架其余各行全部站得住：专色 ✅
（仪器 + B1 读取器 + parity 用例）、圆柱 ✅（仪器 + B2 读取器 + parity
用例）、.asl/.atn/32-bit 三小件 ✅、图案非阻塞，`.cin` 行依旧 web 来源、
无 PS 参与。
### D 清单的参考地图（2026-11-09，两个克隆更新后）

参考项目都动了：Compositor-ref v1.6.2 → v1.6.6（+28），photocraft-ref
+2512 提交（现 d06ad7327）。逐件：

| 件 | 参考 | 给什么 |
|---|---|---|
| A1 专色绘制 | photocraft #10276 | 专色墨以叠印预览在 RGB/CMYK 合成之上 + 平坦文件附加通道不是透明的修复 |
| C2 流式 | photocraft `codecs/src/exr_stream.rs` | PSD/PSB/EXR 导入的有界带状流式（294 行+测试）；后台解码/适配提交 |
| D1 三混合模式 | photocraft `compose/src/composite.rs` | `dissolve_noise(x, y)`——确定性文档坐标哈希、平铺稳定——加 深色/浅色 的路径 |
| D2 blend-if | photocraft `engine`（doc_state/inspect/rasterize_style_cmds） | 解析+应用语义 |
| D3 图层样式 | Compositor `Document/LayerEffects.swift` + `UI/EffectsSheet.swift` | 效果面板交互规格（主要参考）；photocraft 有样式栅格化 |
| D4 色彩范围 | Compositor `Document/ColorRangeSelection.swift` | 对齐我们 `sel.colorRange` op 的可执行规格 |
| D6 亮度蒙版 | photocraft `engine/cmd/channel_cmds.rs` | ⌘⌥2 明度载入选区的语义 |
| D7 计算 | photocraft `engine/cmd/atn_cmds/steps_calculations.rs` | Calculations 命令语义 |
| D8 笔刷动态 | Compositor `Document/BrushStroke.swift` | BrushSettings：压力→笔尖尺寸份额+强度、平滑拖线长度、逐 dab 半径/强度、PS 式笔画封顶（压力+平滑，非全动态面板） |
| D9 操控变形 | photocraft `algo/src/puppet.rs` | 完整求解器：build_mesh(PuppetDensity)、solve/energy/draw_order（MIT 可镜像） |
| D10 波浪 | photocraft `algo/src/lib.rs` Wave/WaveType | 滤镜公式集 |
| D11 频率分离 | photocraft `FilterParams::HighPass` | 高频提取积木；两家都没有完整配方——我们自己组合（模糊分层 + high_pass 都已有） |

C1 的 PNG16 解码无参考（photocraft 用 image crate）；D5 是我们自己的
op，差一个按钮。

## 6. 常设引擎队列（2026-11-09 会话同步——执行，勿重规划）

本次会话钉死了完整需求图景。下方队列是两台机器的常设工作序——认领
下一个待办行、按标准轮次落地、勾行。**不重新规划**：分批是老板复核过
的默认（老板发话即可重排）。

每行标准轮次：format-first（如动字段）→ 双引擎镜像 → UI 入口（或标注
agent-only）→ 行为测试 → parity 门 → ROADMAP + 本台账（+zh）。

| 批 | 行 | 件 | 参考（见上方 D 清单参考地图） |
|---|---|---|---|
| 1 | D5 | **✅ cleanMatte GUI 入口（2026-11-09）**——反向不变量闭合：算法提取到 `src/paint/clean-matte.ts`（op 与编辑器的"清理蒙版（修边）"图层菜单动作跑同一函数，一条历史记录） | 无（自家 op，差按钮） |
| 1 | D4 | **✅ 色彩范围 op（2026-11-09）**——正向不变量闭合：`setMask { colorRange: { color?, sampleAt?, fuzziness? } }`——编辑器内核的衰减提取到 `src/paint/color-range.ts`（Selection.colorRange 现在委托它），软 `invert` = 255−v，恰好一来源守卫 | Compositor ColorRangeSelection.swift |
| 1 | D11 | **✅ 频率分离 op（2026-11-09）**——`frequencySeparate { id, radius }`：图层在原栈位拆成低频（盒模糊，保留原 id，名字+" 低频"）与其上的高频（`<id>-high`，线性光，名字+" 高频"），原始 alpha 两层同带；`high = (orig − low)/2 + 128` 按构造重建至 ±1/255；仅普通 Normal 混合层，拒绝深色；Rust 臂镜像在 ops2.rs/apply.rs——ops-parity 门双引擎跑它（14 文件 0 差、渲染 0 差） | photocraft HighPass 积木；配方我们组合 |
| 1 | D10 | **✅ wave 滤镜（2026-11-09）**——`wave` 调整层（generators 1..64、wavelength/amplitude [min,max]、sine/triangle/square、undefinedAreas clamp/wrap/transparent、seed）：带种子的整数哈希跨引擎一致，位移在预乘平面上 float 直跑（8 位与深色同路径）；Rust 镜像在 pblur.rs——deep parity 门新增 wave 夹具（28/28） | photocraft algo Wave/WaveType |
| 1 | D1 | **✅ Dissolve/深色/浅色——已落地（2026-11-09，27 模式 = PS 全集）**——blendCustom/blend_deep 整像素模式：dissolve 在文档坐标哈希处抖动有效 alpha（镜像 photocraft 的 dissolve_noise，Math.imul ↔ wrapping_mul），darker/lighter 按通道和挑整色；psd-write 导出 dkClr/lgClr；编辑器拾取器新增 溶解/深色/浅色；ops-parity BATCH 带上全部三个（渲染 0 差） | photocraft dissolve_noise + 深色/浅色路径 |
| 2 | D6 | **✅ 亮度蒙版（2026-11-09）**——`setMask { luminosity: { black?, white?, feather? } }`：图层自身亮度即显现强度（⌘⌥2），range 界定显現带，feather 软化两边，顶层 invert 软反转；共享内核 `src/paint/luminosity.ts`（op 与编辑器的"亮度蒙版"图层菜单动作） | photocraft channel_cmds ⌘⌥2 语义 |
| 2 | D7 | **✅ 计算/应用图像（2026-11-09，v1 agent-only）**——`applyImage { id, source: {layerId, channel?}, blendMode?, opacity?, invert? }` 与 `calculations { id, source1, source2, blendMode?, opacity?, invert1?, invert2? }`：通道平面（亮度/red/green/blue/alpha）经灰度集混入本图层蒙版（normal·multiply·screen·add·subtract·darker·lighter·difference·overlay·hard-light·soft-light）；共享内核 `src/paint/channels.ts`，Rust 镜像在 ops2.rs（channel_plane + gray_blend + 共享蒙版烘焙）——ops-parity BATCH 带上两个 op | photocraft steps_calculations.rs |
| 2 | A1 | **✅ 专色合成绘制——已落地（2026-11-09）**——`spotChannels` 增 `color?: [r,g,b]`（加法；PSD 导入默认黑）：合成把 `颜色 × 密度`（专色 PNG 灰度）叠印在扁平结果上——compose() 直空间与 Rust 预乘镜像逐位一致（psd-parity 门专色仪器渲染 0 差）；renderInputFiles 覆盖专色文件，探针缓存随之键控 | photocraft #10276 叠印 |
| 3 | D8 | **✅ 笔刷动态（2026-11-09，确定性 agent-first）**——`strokePath { dynamics: { sizeJitter?, minSize?, opacityJitter?, seed? } }`：逐 dab 变化键在种子整数哈希上（wave 同款哈希——跨引擎一致），尺寸抖动走按直径的内核缓存（0.5 px 量化），不透明抖动缩放 dab 密度；共享 Stroke 引擎（编辑器笔刷浮出时即得）。ops-parity BATCH 带动态笔画用例（对齐 dab 计数顺序后 0 差——两引擎在"计数器先增还是先取 tip"上不一致；测试插桩抓到精确行） | Compositor BrushStroke.swift（压力+平滑规格） |
| 3 | D2 | **✅ blend-if（2026-11-09，agent-only v1）**——图层字段 `blendIf: { this?, under?, channel? }`（PS 混合颜色带）：逐像素灰度门乘进有效 alpha——this 门控图层自身亮度（或 red/green/blue），under 门控该像素处背景亮度；带 blend-if 图层逐像素走 W3C 公式合成（blendChannel 扩至全部可分离模式），非可分离响亮拒绝；深色走查在 blendDeep 门控；Rust 镜像 blend.rs（blend_if_gate + custom() 内双门，x/y 已穿透）且 blend_if 经 sk_composite/composite_unit 穿透；loader 校验（普通像素图层、无效果）；format.md（+zh）记为 agent-only | photocraft engine blend_if |
| 3 | D9 | **已定（老板，2026-11-10）：ARAP 全移植，分期**——photocraft algo/puppet.rs（MIT，1515 行）为可执行规格：① 网格（alpha → SDF → 等值面嵌入三角网格，贴轮廓、按连通分量），② 变形（Liu-2008 分三角 ARAP：局部步由 2×2 协方差拟旋转、全局步每轴稀疏 SPD 共轭梯度、图钉为强软约束、Rigid/Normal/Distort 三模式），③ 渲染（三角栅格化、按最近图钉深度由后往前）。每阶段带门落地 + Rust 镜像。无 PS 神谕——parity 即 TS↔Rust 逐位一致。阶段进度记于此 | photocraft algo/puppet.rs 完整求解器（MIT） |
| 3 | D3 | **① 各效果族面板表面——已落地（2026-11-10）**——效果对话框从部分表面补齐到引擎完整词汇：描边新增 PS 位置选择器（内部/中心/外部，旧字段 inside 保持同步）、发光新增 混合/方法/阻塞/范围/等高线/渐变填充（内发光再加 源）、光泽新增 反向/混合/等高线、斜面新增全部五种样式（含 枕形/描边浮雕）+ 方法/方向/软化/高度 + 双等高线编辑器与等高线范围 + 逐侧 Shading 区（高光/阴影各颜色+混合+不透明度）；PS 风格百分比滑杆（阻塞/范围存 0..1、编辑 0..100）。可复用等高线曲线编辑器（0..255 点，首次编辑才实体化）与共享渐变色标构建器。确定按钮现在只清理本次打开实体化的分区——既有效果被关闭后保留 enabled:false + 参数（隐藏效果保留参数的契约成立）。首个 DOM 级测试 test/effects-panel.test.ts（9 例，jsdom——仓库第一套编辑器对话框测试）。**② 预设保存/应用——已落地（2026-11-10）**：对话框顶部新增 样式预设 行——存为预设 深拷贝"渲染中的样式"（被禁用的分区剔除；空名回落为 样式 N；无任何效果时不保存），应用 整体替换图层 effects 并重开对话框（携带首次打开的快照——每个分区从应用后的状态重建，取消/确定仍横跨整个对话框会话、合并为一条撤销记录），删 移除预设。localStorage `compo.stylePresets`（渐变预设的先例）。**③ .asl 往返——已落地（2026-11-10）**：src/asl.ts 新增 `writeAsl()`，经 ag-psd 的 serializeEffects（ag-psd PSD 写出器同一条、Photoshop 消费的描述符路径）从 compo 效果词汇组装 8BSL 2.3 容器——逆向映射覆盖引擎渲染的每一族（阴影、带位置的描边、叠加含图案像素嵌入与确定性 id、发光的阻塞/范围/等高线/渐变/源、光泽反向、斜面全五样式 + 双等高线经 TrnS + 注入 MpgS、逐侧 Shading、样式自身 blendOptions）；`exportStyles { file, layers? }` op 从项目图层写库（format.md +zh）。验证：Adobe 原版 Abstract Styles.asl 的写→读往返（名字 + 斜面 + 图案引用保留）、全词汇逐字段对拍（读侧归一化——逐停不透明度采样、发光默认实体化、opacity=max(两侧)——与语料验证的导入路径完全一致）、图案像素经两次翻转后逐字节一致、导出→重新套用到新图层的闭环。**D3 完成——PS 真机已验证（2026-11-11）**：导出的 .asl 在 Photoshop 23.0 的 Styles 面板实际加载、compo-check-v2 组双样式缩略图上屏渲染。真机抓到三个写路径序列化缺陷并已由 PS 机修复（src/asl.ts）：ag-psd 给每个 dropShadow 硬编码空 TrnS 等值线（PS 拒绝零点曲线——改为 PS 默认两点线性）、Lefx classID 须为 'Lefx'（ag-psd 留空）、documentMode 须为键序第一的 Objc 描述符（ag-psd 的字段表钉死 long——用裸写入原语绕开）且 blendOptions 只携带非默认字段 | Compositor LayerEffects.swift + EffectsSheet.swift |

**待老板——两台机器不得擅自认领**：
- 深色文档 GIF 导出（渐变工具多色/透明预设一项已陈旧——2026-10-29
  已落地，现关闭）。

本会话已定（勿再议）：R7 止于 223/258；生成线退役——创作走代码绘制；
战斗帧清单移入轨道 A；②③ 排在本队列之后；A2（JPEG 仪器）等 PS 机器
的转换路线一次点击。

批 1 注记 2（2026-11-09，D11 轮——真混合 bug）：频率分离的重建暴露
**线性光在四个引擎里全部写反**——公式是 `s + 2·d − 1`（2×背景），而
PS/W3C 是 `Cb + 2·Cs − 1`（2×源）。两边同错，所以所有 parity 门全绿、
也没有神谕钉住它（语料里没有线性光图层）。已在 compose.ts、
deepcompose.ts、blend.rs、deep.rs 修复——parity 门重跑全清（deep
26/26、kernel PASS、ops PASS，新 frequencySeparate 用例骑在 BATCH 里）。

批 1 注记（2026-11-09，D4/D5 轮）：提取共享函数翻出一个真缓存 bug——
op 在同一 tick 内以相同字节大小重写资产两次（setMask 替换蒙版 PNG）时，
`mtimeMs:size` 戳碰撞，渲染资产缓存与探针内容键**同时**拿到过期平面
（第二次快速 setMask 之后的 probe 回答的是第一张蒙版）。已修：全部
戳改用 bigint stat（纳秒精度）——render.ts 的资产缓存与 probe-cache
的项目键一并。run-tests 增共享函数等价 + 行为行（153 ok）；typecheck
（src+editor）0；manual:check ok。

**批 1 完成（2026-11-09）**——D5 ✅ D4 ✅ D11 ✅ D10 ✅ D1 ✅。两个不变量
违例闭合（cleanMatte 的 GUI 入口、色彩范围 op）；27/27 PS 混合模式；
频率分离与 wave 两个新调整内核；顺手修掉两个真 bug（纳秒戳缓存碰撞、
线性光反写）。全门绿：typecheck 0、run-tests 156、kernel/deep(28/28)/
ops parity PASS。下一批：批 2（D6 → D7 → A1）。

批 2 注记（2026-11-09，D6 轮）：接亮度 Rust 臂时翻出 D4 的漏账——Rust
setMask 分发从未接过 colorRange 分支（ops-parity BATCH 没跑它，所以门
一直绿，而原生引擎会直接 fail 该 op）。本轮补齐：Rust setMask 分发同时
带 colorRange（ops2 color_range_mask，共享衰减）与 luminosity（ops2
op_luminosity_mask），且 BATCH 现在两个都跑——门产出
diss.mask.png/lc.mask.png 双引擎字节一致。「未被跑过的臂等于没镜像」：
parity 门只钉 BATCH 真正执行的东西。

**批 2 完成（2026-11-09）**——D6 ✅ D7 ✅ A1 ✅。三件蒙版/通道能力 + 专色
叠印；D6 轮还补掉了 D4 的镜像漏账（Rust setMask 分发现带 colorRange 与
luminosity，均由 ops-parity BATCH 钉住）。全门绿：typecheck 0（src+
editor）、run-tests 159、kernel/deep(28/28)/ops/psd parity PASS、
manual:check ok。下一批：批 3（D8 → D2 → D9 → D3）。

D8 注记（2026-11-09）：这里的动态刻意是 PS 笔刷动态的 compo 原生重放
语义——"压感"就是种子，抖动笔画逐位可重放（agent-first；PS 的数位板
压感属交互美学，留给摩擦清单轮）。parity 追逐 dab 计数顺序是本轮的
硬仗：一处自增顺序差 = 214/255 的分歧，BATCH 抓住、插桩定位到行。

D9 分期计划（实现前入账，沿 B2 先例）：阶段① 网格——移植 puppet.rs 的
coverage→SDF→等值面嵌入（贴轮廓三角网格、按分量分离）为
src/paint/puppet-mesh.ts + Rust 镜像，配网格结构测试（贴轮廓、分量分离）
——尚不渲染。阶段② 变形——ARAP 能量（局部步：协方差 atan2 旋转；全局
步：稀疏 CG，首轮 R=I）为 src/paint/puppet-solve.ts + 镜像，配变形测试
（图钉平移刚性带动区域、远处区域不动、确定性）。阶段③ 渲染 +
`puppetWarp` op（图钉/模式/密度/格式字段）+ 编辑器工具表面 + parity
BATCH 用例。每阶段独立提交；门按阶段跑。

D9 阶段①落地（2026-11-10）：网格，TS 侧——`src/paint/puppet-mesh.ts`
逐公式移植 puppet.rs 的网格构建（块网格上的 Felzenszwalb–Huttenlocher
EDT、带鞍点解析的行进方块轮廓、Douglas–Peucker 简化、densify、可见性
游走定位 + 中点拆边侧边恢复的 Bowyer–Watson Delaunay、距轮廓半步的内部
三角格、逆 Cuthill–McKee 顶点排序）。结构测试 test/puppet-mesh.test.ts
（3/3：贴轮廓 + 面积匹配、分量分离、密度缩放 + 空掩码）。空网格症状
牵出两个移植 bug，插桩到行：类型数组 `.map` 陷阱（Uint8Array 的 map
返回 Uint8Array——小数 SDF 被砍成零）；块→文档映射丢了 `area.x0`
偏移（网格从 0 扫文档坐标，pad 区域全丢）。**Rust 镜像随阶段②开头
落地**——parity 门在阶段③才跑，此顺序安全且记录在案。

D9 阶段② 开头（2026-11-10）：Rust 网格镜像落地——
`engine-rs/src/puppet_mesh.rs` 逐公式移植 puppet-mesh.ts（EDT、行进方块
轮廓、DP 简化、densify、Bowyer–Watson Delaunay、内部格点、外部过滤、带
序），经 `__puppet-mesh` 调试命令暴露（coverage 二进制进、mesh JSON 出）。
跨引擎比较在实心块上显示**真实分歧**：TS 174 顶点 / 298 三角 / 面积
3399.5 vs Rust 248 顶点 / 366 三角 / 面积 3929.7——间距相同、coverage 相
同、网格不同。TS 的 EDT 切片 bug（`edt1d` 处理了含零填充的全数组而非
列切片）已在 TS 侧修复但分歧仍在；根因可能是 f32/f64 精度或抗锯齿边缘
处理差异。**这是阶段③ parity 门的职责**——网格喂求解器、求解器喂渲染
像素，parity 比较发生在渲染输出而非中间网格。阶段②（ARAP 求解）继续；
网格 parity 调查随阶段③。

D9 阶段②落地（2026-11-10）：ARAP 求解器，TS 侧——
`src/paint/puppet-solve.ts` 逐公式移植 puppet.rs 的变形（余切权重 CSR
矩阵组装、图钉为重心点上的强软约束、锚定分量保持不动、局部步从加权
2×2 协方差拟旋转（Rigid/Normal/Distort 缩放）、全局步经 Jacobi 预条件
共轭梯度逐轴求解（warm start）、40 轮局部/全局交替）。行为测试
test/puppet-solve.test.ts（4/4）：刚性平移（单图钉带动全网格刚性平移）、
确定性、rigid-vs-distort 边长保持、双图钉独立拉动。**Rust 求解器镜像
随阶段③开头落地**——与阶段①同序（parity 门在阶段③才跑）。

D9 阶段③落地（2026-11-10）：`puppetWarp` op + 渲染——ARAP 变形网格栅
格化回图层 PNG（逐三角扫描线填充 + 重心源采样，输出缓冲起始透明，变形
网格外的旧像素透出）；`puppetWarp { id, pins, mode?, density?,
expansion? }` 进 op 表（format.md +zh）；`puppetWarp` 元数据骑在图层上
（加法字段）；守卫（图钉 1..64、有限坐标、普通 Normal 混合像素图层、
拒绝深色、图层锁定）。行为测试 test/puppet-warp.test.ts（3/3）：单图钉
平移形状（旧像素透出）、双图钉独立拉动、守卫。

**D9 TS 侧完成**——网格（①）+ ARAP 求解器（②）+ puppetWarp op 与渲染
（③）。**剩余**：mesh+solve+render 的 Rust 镜像（parity 门在此跑）、
编辑器工具表面（图钉工具随摩擦轮）。跨引擎网格分歧（阶段②发现）是
阶段③ parity 门的职责。

D9 阶段② Rust 镜像落地（2026-11-10）：`engine-rs/src/puppet_solve.rs`
逐公式移植 puppet-solve.ts（CSR 稀疏矩阵、Jacobi CG 求解、余切权重计算、
重心图钉绑定、连通分量锚定检测、局部/全局 ARAP 交替步）。经
`__puppet-solve` 调试命令暴露（coverage 二进制 + 图钉参数进、变形顶点
JSON 出）。跨引擎求解器 parity 在实心块上：**max |diff| = 1e-6——求解
器镜像正确**。顶点数不同（TS 67 vs Rust 123）是网格构建的分歧（阶段②
的发现——SDF f32/f64 问题随阶段③ parity 门）。

D9 阶段③ Rust 镜像落地（2026-11-10）：puppet_solve.rs 新增
render_deformed()（逐字移植三角形光栅化，输出从透明开始）+ main.rs 新增
`__puppet-warp` 调试命令。跨引擎渲染 parity 在实心块仪器上确认：两引擎
都产出 3000 个不透明像素、x 范围一致。D9 Rust 侧完成。

D3 阶段① 落地（2026-11-10）：效果对话框补齐每族引擎完整词汇（描边位置
选择器含 inside 同步；发光 混合/方法/阻塞/范围/等高线/渐变填充 + 内发光
源；光泽 反向/混合/等高线；斜面五样式 + 方法/方向/软化/高度 + 双等高线
+ 逐侧 Shading 区）。可复用等高线曲线编辑器 + 共享渐变色标构建器。确定
按钮只清理本次打开实体化的分区（既有效果关闭后保留参数——"隐藏效果保留
参数"契约成立）。首个 DOM 级测试 test/effects-panel.test.ts（9 例，
jsdom）。

D3 阶段② 落地（2026-11-10）：样式预设 保存/应用/删除——存为预设 保存
渲染中的样式（剔除禁用分区、空名回落 样式 N、无效果不保存）；应用 整体
替换图层 effects 并重开对话框（携带首次快照，取消/确定横跨整个会话为
一条撤销）；删 移除预设。localStorage `compo.stylePresets`（渐变预设
先例）。测试扩到 14 例。

D3 阶段③ 落地（2026-11-10）：.asl 往返——`writeAsl()` + `exportStyles`
op。写出器走 ag-psd 的 serializeEffects（PS 自己消费的路径），以 Adobe
原版库与全词汇逐字段对拍验证；闭环（套用库样式 → 导出 → 重新套到新
图层）通过。**D3 完成——PS 真机已验证（2026-11-11）**——完整样式面板：
① 每族面板表面，② 预设保存/应用，③ .asl 往返（导出库在 PS 23.0
Styles 面板加载上屏；真机修复三个写路径序列化缺陷）。

D9 阶段③ parity 门落地（2026-11-10）：第五道常设门
scripts/rust-puppet-parity.mjs——4 种形状（实心块 / 圆盘 / L 形鞍点 /
双分量）× 3 组 density+mode，逐一断言网格 JSON 逐位一致、渲染 0 delta。
**12/12 通过。** 门在首跑就抓到网格分歧的真根因——不是此前假设的
f32/f64（Rust 镜像全程 f64），而是 Rust Field 构造器的负界回绕：块矩形
越出文档边缘时 `min(负数) as usize` 回绕成巨数、再被 `.min(w)` 钳回成
整行扫描，把填充环误标为 covered——凭空多出一条轮廓（每形状 +52 顶点、
面积虚胖）。TS 的 Math.min 让循环体保持为空。两侧边界都钳到
0..w / 0..h 后网格坍缩为恒等。门的渲染比较还抓到采样规则分歧：ops.ts
对越界源样本是拒绝（像素保持透明），Rust 的 `as usize` 把负数饱和成
(0,0) 去采样左边缘——已对齐为拒绝。**D9 剩余：仅编辑器图钉工具
（摩擦轮）。**

## 2026-11-12——三腿翻转收口 + export 门真因（第二台机器）

交接的 export round-trip 5/6（clip-effects 68 vs 预算 64）**从来不是
三腿翻转的锅**——二分锁定 7a74950（clipFold）：它只落在 Rust，留下两
个隐性破口——①TS 没有 clipFold 渲染（PSD 导入文档两引擎分歧 33）；②
Rust 导出器对可折叠剪贴子层仍导「coverage 烘焙」像素，重导入再折叠
一次，底边 alpha 双计（68）。收口三件：TS clipFold 镜像（compose.ts
折叠 + psd.ts 写标志 + loader 校验，按 tree.rs 折叠数学逐字节镜像含
ties-even 舍入）；Rust 导出器对折叠形状子层导 RAW 像素（重导入折叠即
复现源渲染）；途中抓到 @napi-rs/canvas 的**延迟栅格化陷阱**（池化
scratch 画布 draw 后 release、被后续折叠复用改写，排队中的 drawImage
读到别人的墨——语料 ISSUES #6；折叠副本改用私有画布）。顺路落了
canvas.linear 的 TS 镜像腿（deep-color.ts dDecode/dEncode 选择 +
deepcore run8 + deepcompose exposure 分支）。收口态的门：export
round-trip **6/6**（clip-effects engines 0、roundtrip 58 ≤ 64）、
7 形状折叠 parity 夹具 0 delta（scratch/fold-parity.mjs）、npm test
358 绿、editor build ok、cargo check 清。

语料抽检三连（2026-11-12 续）：①双引擎 loader 的旧特性版本检查全是
等号（组蒙版 !==3、活动蒙版 !==4、EXR <5 误写 !==5、动画 !==7、Rust
白名单 1..=10）——v9/10/11 文档带旧特性被整文档拒绝（zpsd1179 就死在
这）；全改不等号 + 白名单 1..=11。②Rust 效果渐变把 GrFl 的 Lctn 用
parse_percent（/100）读而刻度是 Intr（0..4096）——100% stop 导入成
pos 40.96；grad 闭包改为按描述符 Intr 缩放（同 gradient_of），102 个
stop 全部入界。③zpsd3685 差 18.13 → 渐变修复后降到 6.155，消融定位：
PSD 矢量形状层（椭圆 1，实心橄榄填充 + 蒙版）双引擎都导错——TS 一律
写 rect 填充（椭圆画成矩形）且蒙版资产未落盘，Rust 整层丢弃（空栅格
无 shape）——引擎本身支持 ellipse/roundrect/path 形状，缺口在导入器
的几何感知（ISSUES #9，Track B 候选）。zpsd1179 修复后 TS 可导入渲染，
跨引擎残余 mean 9.4 待同法定位。

Track B 第 4 项落地（2026-11-12 续）：几何感知形状导入（ISSUES #9，
owner 采纳建议，先 ellipse/roundrect）。双导入器按矢量锚点分类几何——
4 曲锚 = ellipse、8 混合 = roundrect、布尔组合/自由钢笔保持像素回退
（消除星星的门依然有效：提升按分类放行，朴素填充层回归无法复发）。
TS：shape 映射发射分类后的 kind（共享 rasterizeShapePixels 支持全部
种类）。Rust：vscg 内容填充经暂存解析（填充描述符先于 vmsk 块——暂存
在 pending_shape_fill，遍历结束后按分类解析）+ Color 臂把路径剪影
（rasterize_vector_mask 平移进图层矩形）× 实色烘焙进栅格。实测：
zpsd3685 面板两引擎都画出橄榄椭圆（99,107,84 两侧一致），跨引擎分歧
6.155 → 0.096；zpsd1179 残余 9.4 → 1.354；布尔形状 PSB（蚂蚁消除）
导入渲染无恙。剩余：栅格器级 AA 边（文字/椭圆边界类，已记录的有界
例外）。同批：strokePath 决策落地（插值验证 + discrete 显式选项 +
format.md 语义），阴影约定与文字 AA 边界入册（ISSUES #3/#5 关账）。
