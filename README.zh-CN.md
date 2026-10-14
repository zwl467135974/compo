# compo

[English](README.md) | 中文

**Agent 原生图像编辑器。项目文件即 API。**

compo 是一个无头分层光栅图像合成引擎。一个项目就是一个普通目录——
`manifest.json` + `images/*.png`——人类与 AI agent 都能直接读写。引擎确定性地
渲染它；probe 命令返回精确像素值，agent 无需视觉模型即可验证自己的工作。
不需要 GPU、不需要服务端、没有锁定。

**北极星：Windows 版 Compositor**——功能完整、轻便、快速、操作习惯与
Photoshop 一致的图像编辑器。下面的引擎与 agent 循环是地基；编辑器是产品
本体（M1–M6 与追赶批次均已落地）。规划——包括 2026-10 对照 Compositor 的
全树差距审计与追赶顺序——见
[docs/ROADMAP.zh-CN.md](docs/ROADMAP.zh-CN.md)
（[English](docs/ROADMAP.md)）。

```
engine (纯 TS) ──┬── CLI          compo render / probe / apply / validate
                 ├── MCP server   同一批调用，作为 agent 工具接口
                 └── editor       Tauri 窗口或任意浏览器里的 vite/TS 编辑器：
                                 绘画/选区/文字工具 + watch 实时热加载
```

## 为什么

扩散模型能生成新像素，但每次调用都花钱、风格会漂移。大多数图像工作——合成、
蒙版、调色、变体、批量派生——本质上是*重新排列你已有的信息*。这一半应该免费、
精确、可重复。compo 就是工作流这一半的编辑面；生成模型只负责真正"新"的部分。

## 安装

```bash
npm install
npm run typecheck
npm test
```

## Agent 循环

```bash
# 1. 脚手架
npx tsx src/cli.ts new demo/scene.compo --width 512 --height 512

# 2. 用一个 ops 批次构建/合成（原子验证 + 保存）
npx tsx src/cli.ts apply demo/scene.compo demo/ops.json

# 3. 渲染
npx tsx src/cli.ts render demo/scene.compo -o out.png

# 4. 客观验证 — 不需要视觉模型
npx tsx src/cli.ts probe demo/scene.compo --at 256,128 --region 0,0,512,512
```

项目 schema 见 `docs/format.zh-CN.md`，agent 编辑项目时遵守的规则见
`AGENTS.zh-CN.md`。

## Demo

```bash
npm run demo    # 通过 ops API 端到端构建 demo/sunset.compo，渲染 + 探针

npx tsx src/cli.ts watch demo/sunset.compo   # 另开终端用 apply 继续编辑——
                                             # 浏览器视图实时更新
npm run gui                                  # 同样内容，原生窗口（tauri dev）
```

一个真实案例——对一个 Phaser roguelike 的已上线资产做序列帧 QA 与图标变体，
并顺带挖出两个引擎 bug——见 [`cases/roguelike/`](cases/roguelike/)
（[中文版说明](cases/roguelike/README.zh-CN.md)）。

**要用 agent 编辑项目？** 见
[docs/writing-compo-files.zh-CN.md](docs/writing-compo-files.zh-CN.md)
——写入侧契约（原子 manifest 重命名、稳定 id、基于探针的验证）以及打开中
的编辑器如何响应外部写入。

## 状态

- [x] `.compo` 格式 v1：图像图层、调整图层、光栅蒙版、9 种混合模式、
      非破坏变换（移动/缩放/旋转/翻转）
- [x] 调整：exposure、levels、curves、hue-saturation、invert
      （调整图层 opacity = 强度；蒙版限定作用范围）
- [x] 渲染前验证并一次性列出全部问题；manifest 原子写入
- [x] CLI：new / validate / render / probe / apply
- [x] MCP server（5 个工具）
- [x] 像素级测试套件
- [x] 实战加固：像素共享导入（`importImage`）、程序化填充（`fill`——蒙版与
      色罩不再依赖外部脚本）、保 id 的 `replaceImage`、多 region 探针
- [x] 实时视图：`compo watch`——文件监听热加载，SSE 推送到浏览器（渲染耗时、
      图层数、中间态完整问题列表）；除引擎自身外零依赖
- [x] 原生壳：`npm run gui`——Tauri 窗口拉起 watch 服务并常驻其 URL
      （`COMPO_PROJECT=<目录>` 或命令行参数指定项目）。引擎保持
      TypeScript——壳只管生命周期
- [x] M1 编辑器骨架——vite+TS 编辑器（无框架）跑在 Tauri 窗口：视口（缩放/
      平移/空格拖拽、像素网格、棋盘底）、图层面板（可见性/不透明度/混合/
      排序/重命名/Ctrl+J）、移动+变换（Ctrl+T，含 Ctrl 拖角的自由扭曲——
      透视或对折双三角，移植自 Compositor 的 DistortWarp）、撤销/重做、
      PS 快捷键层；
      浏览器与 CLI 渲染经 `scripts/pixel-diff.cjs` 对 `cases/parity-opaque.compo`
      与 sunset demo 验证逐位一致（0 差异字节）
- [x] PS 一致性 UI 补齐（2026-10-14）：菜单栏（文件/编辑/图像/图层/选择/
      视图/设置）、画布与图层的右键菜单、Delete 清除选区像素（永不删层）、
      Ctrl+N 新建文档 / Ctrl+Shift+N 新建图层、Ctrl+K 设置中心、Ctrl+Shift+P
      命令面板、数字键设工具不透明度、选框 Shift=正方 / Alt=中心绘制并配
      选项栏四枚布尔按钮、Tab 隐藏界面 / F 循环屏幕模式、[ ] 走 PS 预设
      阶梯且 Shift+[ ] 调硬度、选项栏数值可拖动可双击键入、吸管(I)/抓手(H)/
      缩放(Z)/裁剪(C) 补齐工具栏 PS 槽位、Alt+点击图层行切换剪贴蒙版
- [x] M2 选区与绘画：压感笔刷/橡皮（平滑、软边密度）、模糊/涂抹/液化
      （向前变形）笔刷，矩形/椭圆/套索/多边形套索/魔棒 + Shift 加/Alt 减、
      羽化/扩展/收缩、色彩范围选择、渐变工具、浮动选区、蒙版目标绘制、
      填充/形状一笔式操作——每个手势一条撤销
- [x] M3 调整与结构（格式 v2–v4）：20 种调整实时预览、蒙版绘制、直通
      图层组、剪贴蒙版、组蒙版（v3）、活蒙版——以另一图层像素作门控
      （v4）、Photoshop 十种图层效果中的九种（图案叠加待图案解析）
- [x] M4 文件互通：导入图像 + SVG + PSD/PSB（PSD 走 ag-psd——文本层入为
      可编辑 TextSpec、纯色填充层入为可改色形状图层、调整层入为 compo
      活调整层；PSB 走自写零依赖
      8BPB 读取器、经同一转换器）+ 相机 RAW
      （LibRaw：CR2/CR3/NEF/ARW/DNG 等）+ HEIC（libheif）——RAW/HEIC 经懒加载
      wasm 解码、落为 PNG 图层，浏览器/CLI 逐位一致；导出 PNG/JPEG/PDF
      （质量/大小预览）
- [x] M5 打磨：数位板压感、标尺 + 可拖拽参考线（持久化为 `guides[]`）、
      导航器小地图、Ctrl+K 命令面板、全屏、`npm run gui:build` 产出
      NSIS/便携包
- [x] M6 agent 回归：打开中的编辑器实时采纳外部 agent 写入；有未保存编辑时
      弹窗询问、绝不静默覆盖；写入侧契约见
      [docs/writing-compo-files.zh-CN.md](docs/writing-compo-files.zh-CN.md)
- [x] 对照 Compositor 的追赶批次（2026-10 审计）：文字工具（可再编辑
      TextSpec runs）、仿制图章+修复笔刷、对象/主体选择+引导蒙版精修
      （贴合图像边缘、找回发丝）、内容感知填充（多尺度 PatchMatch——
      移植参考项目自己的 C 引擎）、
      Camera Raw 智能滤镜面板、直接像素滤镜、多标签项目、多层变换、
      画布视图旋转、可编辑形状图层、PDF 导出——完整清单与诚实的剩余
      差距审计（深色深、GPU、ML、Camera Raw 深度、PSD 深度）见 ROADMAP

## 参考

- **[Compositor](https://github.com/robbietilton/Compositor)**（Robby Tilton，MIT）——
  本项目的主要参考。它是一个免费开源的 macOS 全功能图像编辑器；其 `.comp` 项目
  （PNG 图层目录 + manifest，AI agent 可直接写入，打开中的项目随之实时更新）
  正是 compo `.compo` 格式所延续的思路。我们同样沿用了它「渲染前全量验证、一次
  报出所有问题」的安全姿态、图层词汇表（调整层/蒙版/混合模式/非破坏变换），
  以及其文件监听实时更新模型——我们的 `watch` 服务与编辑器的外部写入采纳
  正循此实现。自 2026-10 起我们在本地保有它源码的完整检出，作为
  Photoshop 对齐行为的可执行规范（见 AGENTS.md）；ROADMAP 载有对它的
  逐文件差距审计。

## 许可

MIT
