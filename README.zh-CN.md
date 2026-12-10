# compo

[English](README.md) | 中文

**一个按你的习惯工作、也按代理的习惯工作的图像编辑器。**

compo 是一个功能完整、轻量、快速的图像编辑器，操作习惯与 Photoshop
一致。每个文档都是一个普通文件夹——`manifest.json` + `images/`——
人在桌面应用里编辑，AI 代理（或你自己的脚本）可以直接读写。引擎确定性
渲染，probe 命令返回精确像素；这一切不需要 GPU、不需要服务器、不需要
联网。

![compo 编辑器里的一张真实照片——图层面板里是一套非破坏的精修栈](docs/assets/readme/app-hero.jpg)

*桌面编辑器里的一张真实照片。右边的面板就是整个精修——频率分离、只作用
在低频层上的肤色均匀、做成柔光图层蒙版的减淡加深、调色、外观、题字——
每一行都还能接着改。*

## 一览

| | |
|---|---|
| **给人用** | 一个带着 Photoshop 习惯的桌面编辑器——同样的布局、同样的工具字母、同样的快捷键。界面目前是中文。 |
| **给代理用** | 同一份文档，走同一套 ops API、CLI 和 MCP 服务器：一批操作整体校验，结果用像素探针验证，不靠视觉模型。 |
| **非破坏** | 41 种调整、27 种混合模式、Photoshop 的十种图层效果、图层组、图层蒙版与矢量蒙版、剪贴蒙版。 |
| **色彩** | 16 位与浮点文档端到端编辑；带 ICC 软打样的 CMYK 印刷管线。 |
| **文件** | 导入 PSD/PSB，导出 PSD，相机 RAW、HEIC、SVG、EXR / HDR / DPX、GIF。 |
| **引擎** | 纯 TypeScript，浏览器和 Node 里都能跑；另有一份 Rust 镜像，由对拍闸门钉在同一个答案上。只用 CPU，可离线。 |
| **经过验证** | 879 个测试；浏览器与 CLI 渲染逐位一致；PSD 导入对着 258 个 Photoshop 出品的文件对拍。 |

## 它长什么样

### 精修

![前后对比——一张人像的精修：肤色匀了，雀斑留着](docs/assets/readme/sheet-retouch.jpg)

*左边是原片，右边是上面那张图里那个文档的渲染结果。雀斑是特意留下的：
高频层负责纹理，它下面的图层负责把肤色和光线匀开。*

![选择并遮住——在 ML 主体选区上打开，红罩实时预览](docs/assets/readme/app-refine.png)

*在 ML 主体选区上的选择并遮住——平滑、移动边缘、对比、羽化、吸附边缘，
红罩实时预览，应用回选区或烘焙成图层蒙版。*

![曲线对话框——直方图与逐通道曲线，旁边是图层栈](docs/assets/readme/app-curves.png)

*带直方图与逐通道曲线的曲线对话框，旁边就是它编辑的那条图层栈。*

### 抠图与商品图

![前后对比——影棚里的运动鞋放到纯白底上；一只手表从桌面里抠出来放到渐变底上](docs/assets/readme/sheet-cutout.jpg)

*选择主体用内置的 ML 模型在 CPU 上离线完成；蒙版去边后，主体落到纯白或
新的背景上。*

### 证件照

![一张生活照，然后是同一张人像的白底、蓝底、红底证件照](docs/assets/readme/sheet-idphoto.jpg)

*一张生活照进去，三张证件照出来：抠出主体，换上要求的底色。*

### 封面、主视觉、商品主图

![九件在 compo 里做出来的商业作品——封面、咖啡主视觉、电商主图、618 大促主视觉、杂志图文页、婚纱相册跨页、应用商店截图](docs/assets/readme/wall-campaign.jpg)

*九件用图库照片在 compo 里做出来的交付件：知识类封面、咖啡主视觉和它的
渠道裁切、带卖点标注的电商主图、618 大促主视觉、图文页、婚纱相册跨页、
应用商店截图。*

## 代理循环

![一个代理一次一批 ops，把一张照片做成主视觉](docs/assets/readme/agent-loop.zh-CN.gif)

*一张真实照片做成一张主视觉：导入并铺满画布、Camera Raw 调色、渐变遮罩、
文案做成文字图层——最后一步 probe 把日期色块读回来，正好是
`{"r":58,"g":122,"b":90}`。每一帧都是真实的 `render` 结果。（这个 GIF 由
本仓库生成：`npx tsx scripts/make-readme-gallery.ts gif`。）*

```bash
# 1. 脚手架
npx tsx src/cli.ts new demo/scene.compo --width 512 --height 512

# 2. 一批 ops 构建/合成（整体校验，原子保存）
npx tsx src/cli.ts apply demo/scene.compo demo/ops.json

# 3. 渲染
npx tsx src/cli.ts render demo/scene.compo -o out.png

# 4. 客观验证 —— 不需要视觉模型
npx tsx src/cli.ts probe demo/scene.compo --at 256,128 --region 0,0,512,512
```

把一份文档交给代理，为什么放心：

- **一批操作，要么全成要么不动。** `apply` 先校验整个结果再保存——错的
  一批什么也不改。干跑只回一张结果预览，不落盘。
- **会量的眼睛。** `probe` 返回点上精确的 RGBA、区域上的均值 / 最小 /
  最大 / 覆盖率，还有百分位、剖面、边缘和方向。对齐和颜色的问题从不经过
  视觉模型。
- **锁对代理同样有效。** 锁定的图层——或者可能是 owner 亲手画过的图层——
  会被拒绝，错误信息点出是哪一层、出路在哪。每个图层都记着是谁做的。
- **修正是协议。** owner 动手改了代理的活，笔画会作为一个修正版本回来；
  `replayRevision` 一次调用就把它们落下去。
- **两只手，一份文档。** 运行中的编辑器按图层合并代理的写入，绝不覆盖未
  保存的人工修改；owner 撤销一次同步就是一步。
- **放心重试。** 每个会改动文档的调用都带上 `opId`：超时的调用重放它记
  下来的结果，绝不会做两遍。

![设置对话框的 AI / MCP 接入页——Claude Code、Codex、Claude Desktop、Cursor 一键连接](docs/assets/readme/app-mcp.png)

*设置 › AI / MCP 接入，一键把 compo 接到 Codex、Claude Desktop 或 Cursor
（首次改写前自动备份配置文件），或者复制标准 JSON 给别的 MCP 客户端。*

项目格式见 [docs/format.zh-CN.md](docs/format.zh-CN.md)；代理编辑项目要
遵守的规则在 [AGENTS.zh-CN.md](AGENTS.zh-CN.md)。手册只写一遍，读法有三
种——手册页面、应用内帮助（帮助 › 操作手册，`F1`）和生成出来的代理
skill。一个真实案例——对一款已上线游戏的精灵条 QA 与图标变体——写在
[`cases/roguelike/`](cases/roguelike/)；素材属于美工团队、不随仓库分发，
所以其中的命令只在本地有这些资产时才能跑。

```bash
npm run demo                                # 用 ops API 端到端构建 sunset 演示
npx tsx src/cli.ts watch demo/sunset.compo  # 实时视图；另一个终端 apply 即时更新
```

## 能做什么

- **绘画** —— 笔画是数据的画笔引擎：不透明度、大小和流量跟笔压走，倾斜 /
  角度 / 圆度传到笔尖，笔的橡皮端自动换工具，重放笔画记录能逐字节还原画
  出来的像素。平滑、散布、双重画笔、纹理、画布颗粒、对称；橡皮、模糊与
  涂抹画笔、向前变形画笔、减淡 / 加深 / 海绵、颜色替换、背景橡皮擦、
  历史记录画笔、图案图章。
- **修饰与修复** —— 斑点修复（三种模式）、修复画笔、仿制图章、内容识别
  填充 / 缩放 / 移动、移除主体、液化、Puppet Warp、频率分离、清理蒙版
  （去边）。
- **选区与蒙版** —— 选框、套索、魔棒、色彩范围、选择主体（内置 u2net，
  离线）、选择并遮住、羽化与边缘感知羽化、路径与选区互相转换、蒙版绘画、
  解链蒙版。
- **影调与色彩** —— 41 种实时、可蒙版的调整：曲线、色阶、带 HSL 混色器 /
  颜色分级 / 参数曲线的 Camera Raw、色相饱和度、色彩平衡、可选颜色、渐变
  映射、黑白、照片滤镜、自然饱和度、模糊画廊（渐进 / 场景 / 带散景高光的
  光圈 / 移轴）、降噪、锐化、半调图案、颗粒、暗角、镜头校正与色散。
- **图层** —— 直通组、剪贴蒙版、27 种混合模式、混合颜色带、填充不透明度、
  Photoshop 的十种图层效果（`.asl` 样式库直接装载）、对齐与分布、对代理
  同样有约束力的锁。
- **文字、形状、矢量** —— 可反复编辑的文字、十五种变形文字预设、带实时
  描边的抗锯齿形状、带路径布尔的钢笔工具、命名路径面板。
- **深色与印刷** —— 16-bit PNG / EXR / Radiance HDR / DPX 文档全程浮点
  合成，41 种调整在深文档上全部浮点直取；CMYK TIFF / JPEG / 印刷 PDF
  导出，用系统已装的 ICC profile 软打样和溢色警告。
- **文件** —— 导入 PSD/PSB（图层保留）、流式低内存导出 PSD、相机 RAW、
  HEIC、SVG、GIF 读写。
- **自动化** —— 每个文档都能端到端脚本化（见上）：ops API、`compo batch`
  流水线、多尺寸导出、记得一层是怎么做出来的配方、关掉文件也还在的历史
  快照。
- **一个被约束住的代理** —— 逐图层的来源与锁、owner 的修正版本、幂等调用、
  协作式取消（被取消的 24MP 任务 ≤44ms 内停下），还有一本手册——里面引用
  的每个菜单项和每条验证命令都由闸门检查。

## 底下是怎么回事

- **两个引擎，一个答案。** 引擎是纯 TypeScript，浏览器（编辑器）和 Node
  （CLI 与 MCP）里都跑；另有一份 Rust 镜像，给原生绘画引擎带着同一套 ops，
  对拍闸门把两者钉在同一个答案上（ops、refineMask、hygiene、fieldStrokes、
  validate）。浏览器与 CLI 的渲染在语料上逐位一致。一个 13 步的手绘肖像在
  53 张图上与 TS 逐像素一致——用时 38.9 秒对 70.9 秒。
- **为大画布而建的绘画引擎。** 画笔跑在带 SIMD 的 wasm 引擎上：4000×3000
  的画布上，交互帧时间从约 15.4 ms 降到 0.38–1.93 ms；一笔下去只重算它碰
  到的那块矩形。
- **PSD，双向。** 导入保留图层；导出走流式——一个 64.77 MB 的 PSD 写出来
  `ArrayBuffer` 零增长（原来 +230.2 MB），内存峰值 632.1 MB（原来
  1028.9 MB）。精度对着 258 个 Photoshop 出品的文件来量：228 个落在闸门的
  容差内（均值 ≤ 1/255，p98 ≤ 8/255）。
- **没有前置依赖。** 只用 CPU——不要 GPU、不要驱动、不在运行时下载、不
  连外部服务。ML 模型装在安装包里（74.39 MiB）。
- **一本不会过时的手册。** 每种语言 111 页，打进应用里，也生成代理
  skill。引用的菜单项在编辑器源码里找不到、或者某一页的验证命令不再通
  过，闸门就会红。
- **用真实数据做镜头校正** —— 内置 lensfun 数据库（1250+ 支标定镜头）
  逐镜头校正畸变、色散和暗角。

## 下载

**Windows 10+ x64，无任何前置依赖**（无需 GPU、无运行时下载，ML 模型
内置在安装包里）：

- `compo_0.8.0_x64-setup.exe` —— NSIS 安装器，推荐
- `compo_0.8.0_x64_en-US.msi` —— MSI 格式，适合统一部署

从仓库的 **Releases** 页面获取（`v0.1.0` → `v0.8.0`）。当前版本说明：
[docs/release-notes.zh-CN.md](docs/release-notes.zh-CN.md)。

## 快速上手（给美术同学）

1. 安装并启动——文件选择器会打开你的文档。
2. 一切都在 Photoshop 放它的位置：同样的五区布局、菜单栏、工具字母
   （`V` 移动、`B` 画笔、`E` 橡皮、`M`/`L`/`W` 选区、`J` 修复、
   `S` 仿制图章、`I` 吸管、`H`/`Z` 抓手/缩放、`C` 裁剪、`T` 文字、
   `U` 形状、`G` 渐变、`R` 旋转视图）。
3. 习惯都成立：空格拖拽平移、`Ctrl+0` 适配、数字键调不透明度、
   `[` `]` 调笔刷、`Shift`+`[` `]` 调硬度、`Tab` 隐藏界面、画布和
   图层右键菜单、`Ctrl+Z`/`Ctrl+Shift+Z` 撤销重做、`Alt+Backspace`
   填充。`Ctrl+K` 是设置，所有快捷键都可以在里面改。`F1` 打开手册。
4. **文档是文件夹。**"另存为"选择一个新文件夹；整个文档可携带、可进
   版本管理。可导入 PSD/PSB（图层保留）、相机 RAW、HEIC、SVG 和普通
   图片，也能导出回 PSD：图像层保留名称、不透明度、混合模式与紧贴的
   裁剪框（变换、蒙版、剪贴链和图层效果烘焙进像素），组仍是组，调整层
   随合并图一起带走。

哪里感觉不对，先看
[docs/release-notes.zh-CN.md](docs/release-notes.zh-CN.md) 里如实记录的
本版已知缺口。

## 这份 README 里的图

没有一张是效果示意图。编辑器截图是在真实编辑器里打开那个精修文档拍的；
前后对比、作品墙和两版 GIF 由 `scripts/make-readme-gallery.ts` 合成——原
片取自 `corpus/*/materials` 里登记过的素材（Pexels 与 Unsplash，可免费
使用），成品取自语料任务记录下来的交付件，每一件都是靠量出来的验收判定
通过的，不是靠观感。精修文档本身就是脚本里的一批 ops：
`npx tsx scripts/make-readme-gallery.ts showcase <dir>` 可以把它搭出来，在
编辑器里打开。

## 开发

```bash
npm install
npm run typecheck   # 双目标：node (src/) 与浏览器 (editor/)
npm test            # 879 个测试
npm run editor:dev  # 浏览器里跑编辑器（?project=demo/sunset.compo）
npm run gui         # 原生窗口（tauri dev）
npm run gui:build   # 发布安装包（NSIS + MSI）
```

引擎在两个目标上都是纯 TypeScript——浏览器与 CLI 渲染保持**逐位一致**
（`scripts/pixel-diff.cjs`，0 差异字节）。设计决策、完整里程碑台账和
如实的差距审计在 [docs/ROADMAP.zh-CN.md](docs/ROADMAP.zh-CN.md)
（[English](docs/ROADMAP.md)）。

## 参考

- **[Compositor](https://github.com/robbietilton/Compositor)**（Robby
  Tilton，MIT）——我们的首要参考：一个免费开源的 macOS 全功能图像
  编辑器，其 `.comp` 项目（PNG 图层文件夹 + 代理可直接写的 manifest）
  正是 compo `.compo` 格式的思想来源。我们在本地保留其完整源码作为
  Photoshop 一致性行为的可执行规格（见 AGENTS.zh-CN.md）；ROADMAP 里
  有对它的逐文件差距审计。

## 许可

MIT
