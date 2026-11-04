# PS 重存裁决 —— D1 的艺术家步骤

[English](resave-verdict.md) | [中文](resave-verdict.zh-CN.md)

D1（真实文件保真）严格门已过 2/6；其余四个文件的残差已全部定性
（ROADMAP 第 38 轮）。其中一个问题——卡牌数字的文本带与 我超勇猛的
色带到底可不可信——是 Photoshop 的问题，不是引擎的问题：必须把存储
合成图与 Photoshop 今天对同一图层栈序列化出来的结果做对比。这个工具
包跑这个对比；Photoshop 由你（或艺术家）来开。

## 操作规程（10 分钟）

1. 在 Photoshop 里打开原文件（卡牌数字 / 我超勇猛）。
2. `文件 → 存储副本`（或另存为）为 **PSD**，勾选 **最大兼容**——存储
   合成图就是我们要对比的东西。
3. 运行：
   ```
   npx tsx scripts/resave-verdict.ts <原文件> <重存文件> [我们的render.png]
   ```
   （render 可省略；我们的在各 D1 目录下，例如
   `scratch/d1-游戏内-卡牌数字/render.png`。）
4. 读结论块，连同证据表一起贴进 ROADMAP 的 D1 行。

## 三种结论的含义

- **RESIDUAL RESOLVED** —— 重存合成图在严格门下与我们的渲染一致：
  旧的存储合成图是陈旧的；对该文件自身的重存判 PASS。
- **PHANTOM CONFIRMED** —— Photoshop 自己的重存就把存储合成图搅出了
  与我们残差相当的量级。旧合成图不是稳定神谕；对它的"差异"不含缺陷
  信息。改用重存文件当神谕重新计分。
- **RESIDUAL REAL** —— 重存稳定而我们仍不同：引擎工作项成立
  （消除星星的 vscg 渐变描边光栅化、我超勇猛的 clip×stroke 种子合成器）。

## 证据

每次运行写出 `scratch/resave-kit/out/<文件>-sheet.png`（原件 | 重存 |
我们的——旁边是 ×8 差异图）和 `<文件>-resave-diff.png`。卡牌数字的
现状（存储 | 我们的 | 差异）已预置在
`scratch/resave-kit/out/卡牌数字-current-sheet.png`——差异图上的文本带
与参考框细线，正是重存要裁决的两个区域。
