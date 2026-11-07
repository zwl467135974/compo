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

## 4. 主线下一步

2026-11-06 大扫除后的状态：另一台机器关闭了整张能力缺口清单（A–I）、
模糊族 + 半调 + 体积光、DPX 编解码、深度批次 1–5（deep parity 26/26，
285 个测试）、性能批次和 **.asl 读取器**（db167ce，用本机的夹具验收）。
本机关闭了 .atn 验收（79010fc）和 D1 导入。**§3 点名需要 PS 的项现在
只剩一项没做：32-bit 色调 artist 探针文件**（COM、多饱和度——重开封存
的 32 位三小项的钥匙）。下一步（两台机器皆可）：铺下一批 Phase 1
任务卡（电商：详情页拼图、直通车变体；人像：批量精修）——每张带
材料 + probe 验收仪——然后跑 `scripts/agent-regression.ts`：每个失败
归因一条**软件缺陷**（修）或**技能缺陷**（练）。审美验收代理指标在
本阶段内定下。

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
