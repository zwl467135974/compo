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
- **.asl 样式库**（batch 2 收尾）：容器 + 键布局已设计；验证需要的真
  PS 导出 .asl **本机就能产**（PS 23.0 + COM）。
- **.atn 回环验收**：我们的 smoke 写出器对真 PS 录制的 .atn 仍差 4 字节
  （value OSType）——参考 .atn 就在本机用 COM 录。
- 明确推迟：photocraft 式 job 模型（`wait:false` + jobs.list/cancel——
  Phase B，等 UI 需要进度条）。

## 3. 需要 Photoshop 的（或要我们自己造的）

**A. 等 Photoshop 应用产出的：**

| 项 | 需要什么 | 机器 |
|---|---|---|
| .asl 样式库验证 | 真 PS 导出的 .asl | **本机**——PS 23.0 + COM 已验证，脚本建样式就地导出 |
| .atn 回环验收 | 真 PS 录制的 .atn | **本机**——用 COM ActionManager 就地录制 |
| 真文件取证（重存裁决、artist 探针文件——如 32-bit 色调语义的多饱和度探针） | PS COM 自动化 | **本机**（消除星星/弹窗/卡牌数字 的重存已跑通） |
| 任务卡的**真实素材库**（真实 RAW / 多层 PSD 交付物） | 教程挖掘 + 素材收集 | 任意 |

**B. 要我们自己造的能力缺口（参考调研清单，已更新）：**
已落地——.atn 解析、denoise-nlm、取消预算、zstd 打包、解码一次。
仍开放：**智能对象**（含 Cylinder warp）、**Content-Aware Move/Scale**
（接缝雕刻）、**模糊族**（Field Blur 钉点 / Tilt-Shift / Radial /
半调图案）、**专色通道**（PSD/TIFF 附加采样）、**DPX / Cineon / IFF
格式**、**路径文字 / 区域文字**、深度保持编辑（16-bit/HDR 穿过 8-bit
编辑）、Volumetric Light、更广的 opt-in GPU 面（CPU 硬底线不变）。

## 4. 主线下一步

**分工定死**（老板，2026-11-05）：本机承包所有依赖 Photoshop 的
项目；另一台机器做其余（任务卡、引擎性能、语料研究）。按序立即
解锁：(1) 在本机导出真 .asl、录制真 .atn（§2 的两个验证）；
(2) 铺下一批 Phase 1 任务卡（电商：详情页拼图、直通车变体；人像：
批量精修）——每张带材料 + probe 验收仪——然后跑
`scripts/agent-regression.ts`：每个失败归因一条**软件缺陷**（修）或
**技能缺陷**（练）。审美验收代理指标在本阶段内定下。
