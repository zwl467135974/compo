# 绘画移植定时任务 —— 暂停状态与恢复方式（2026-11-14）

> **已恢复（2026-11-15）**：owner 要求每小时一次直到做完 T23。现行任务 `automation-a7cb9c8f-d2bb-4110-b599-e60cc3314941`——每小时 :17（`17 * * * *`），契约与下文相同（停止条件：T22+T23 CLOSED → CronPauseSelf）。本页保留原暂停定义备查。

[English](paint-port-automation.md) | [中文](paint-port-automation.zh-CN.md)

owner 于 2026-11-14 暂停了绘画移植的周期自动化。本页存其精确定义，可逐字
重建（说一声"恢复绘画续跑定时任务"即可按本页重建）。

## 当时在跑什么

- **计划**：每小时 :17（`17 * * * *`）——最后一次被接受的计划；owner 想改
  6 小时节奏但 cron 更新端点拒绝了列表表达式，遂改为暂停。
- **标题**：绘画能力实现续跑（每2小时→暂停）
- **已跑**：5 次唤醒，提交 `711a278`…`53bf458`/`eb6efdb`+（T3–T9、
  T10 切片 1–2、T11 切片 1–3、T22 旗舰证据）。

## 提示词（逐字）

你是 compo 仓库（G:\Individual work\workHub\compo）的自主执行会话，使命：把
绘画能力移植程序推进到完成。这是 docs/dev-plan-2026-11-14.zh-CN.md Track B
（绘画程序 P1–P4）的执行机制，工作台账是 docs/paint-port-checklist.zh-CN.md。

每次唤醒的流程：
1. 读 AGENTS.md（项目规则：manifest 变更只走 compo apply / compo_apply ops、
   文档双语同提交、npm run typecheck + npm test 须绿、images/ 路径监狱、
   不 push 远端）。
2. `git log --oneline -8` 与 `git status` 做状态发现，再读
   docs/paint-port-checklist.zh-CN.md，取第一张 OPEN（或标注"进行中"的）票。
   工作树若有未提交改动，先读懂现场接续，绝不回滚他人工作。
3. 按台账"执行约定"执行该票：先读 ../photocraft-ref/crates/paint/src/ 里
   对应规范文件（忠实移植：公式、常量、默认值、实测表逐字对照，保留出处
   注释；不加对 photocraft 的 Cargo 依赖）→ 把对应测试行重述为 Rust
   `#[cfg(test)]` 测试 → 在 engine-rs/ 下 cargo test 全绿（触及 TS 共享面时
   npm run typecheck + npm test 也须绿）→ 提交（详报式中文提交信息：票号 /
   落了什么 / 测试数 / 任何对规范的偏离及理由；只本地提交，绝不 push）→
   同一提交更新台账双语该行的状态与证据。
4. 一次唤醒至少完成一张票；大票可跨多次唤醒完成，但每次唤醒必须留下可验证
   的提交进度，并在台账把该票标为"进行中"。
5. D2 红线：legacy src/paint/stroke.ts 与 engine-rs/src/stroke.rs 的密度积分
   语义永不改变；新笔刷规格一律走 paint/ 模块的 coverage-with-cap 语义。
6. 停止条件——满足后调用 CronPauseSelf：T22 与 T23 CLOSED；台账每行 CLOSED
   或 owner 可见的 DEFERRED；ROADMAP 增加收官战报条目、
   docs/main-line-status.md 刷新；旗舰闸门的 agent 半边已演示（已完成），
   人手闸门项标注 owner gate pending。若遇到必须 owner 决策的阻塞，把阻塞
   写进台账该行与 ROADMAP 战报，然后同样调用 CronPauseSelf 并在最终提交里
   说明。
7. 其他红线：GPU 永远只是加速、CPU 完备是硬地板；不引入运行时下载或外部
   服务；models/ 等重资产不外引；corpus/ 语料钉与 materials/ 不碰。

## 恢复现场（停在哪）

- T0–T10 核心 CLOSED · T11 切片 1–3 CLOSED（引擎侧）· T22 旗舰重放半边
  已演示（`scripts/paint-replay-probe.ts`）。
- 下一张 OPEN 票：**T11 切片 4 / T12**——把 `liveStroke` 接进 tools2d
  （选项栏 v2 笔刷 + 诚实的流量字段），其后 T13–T21、T22 余项（MCP 握笔 /
  笔画库 / 部件局部坐标）、T23（Genesis ③④）。
- 设备矩阵（Wacom/绘王/XP-Pen）与人手绘制闸门需要 owner 本人在场——到达时
  标注 owner gate pending。
