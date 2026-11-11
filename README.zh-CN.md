# compo

[English](README.md) | 中文

**一个按你的习惯工作、也按脚本的习惯工作的图像编辑器。**

compo 是一个功能完整、轻量、快速的图像编辑器，操作习惯与 Photoshop
一致。每个文档都是一个普通文件夹——`manifest.json` + `images/*.png`——
人在桌面应用里编辑，AI 代理（或你自己的脚本）可以直接读写。引擎确定性
渲染，probe 命令返回精确像素；这一切不需要 GPU、不需要服务器、不需要
联网。

![一个代理通过 ops API 把一张图修完](docs/assets/agent-loop.gif)

*一个代理、一条终端、一张成图。每一帧都是真实的 `render` 结果——
镜头校正去暗角、颜色替换画笔、弧形标题字，最后用像素 probe 验证。
（这个 GIF 本身也是由本仓库生成的：`npx tsx scripts/make-agent-demo.ts`。）*

![同一套流水线驱动的新引擎能力](docs/assets/capability-showcase.gif)

*更新的引擎能力，同一条流水线：波浪变形湖面、puppet warp 弯风筝尾巴、
光圈模糊 + 散景让太阳出焦而不发灰、种子抖动笔刷点鸟、ML 主体蒙版抠出
风筝——每一帧都是真实的 `render` 结果。（生成：
`npx tsx scripts/make-capability-demo.ts`。）*

## CLI 渲染的作品

下面每张图都完全由 compo 生成——程序化图层 + 调整层堆栈 + 精修收尾，
没有借助任何外部编辑器。脚本在仓库里
（`npx tsx scripts/make-heroes.ts all`）。

| 山间暮色 | 星夜极光 | 流光（深色 16-bit） |
|---|---|---|
| ![山间暮色 — 多层大气透视山脉、镜头光效、变形标题、波浪湖面](docs/assets/hero-dusk.png) | ![星夜极光 — 极光带、星野、月晕、镜面湖](docs/assets/hero-aurora.png) | ![流光 — 深色 16 位浮点合成：柔色场流动辉光](docs/assets/hero-flow.png) |

山间暮色：4 层大气透视山脉、镜头配置文件暗角、太阳变形宽银幕光效、波
浪扭曲的湖面倒影、弧形中文标题、颗粒 + 暗角收尾。星夜极光：三条极光带
经场景模糊融成辉光，压在星野上，月亮月晕，镜面湖反光，夜间专用收尾参
数。流光：**深色 16 位浮点**合成——五个 HDR 色场经波浪滤镜流动、高斯
融化、从 HDR 高光处起辉——整条流水线浮点直通，无 8 位回退。

```
引擎（纯 TS）──┬── 桌面应用   原生窗口里的 PS 习惯编辑器
              ├── CLI        compo render / probe / apply / validate
              └── MCP 服务器 同一套调用作为代理工具接口
```

## 下载

**Windows 10+ x64，无任何前置依赖**（无需 GPU、无运行时下载，ML 模型
内置在安装包里）：

- `compo_0.5.0_x64-setup.exe` —— NSIS 安装器，推荐
- `compo_0.5.0_x64_en-US.msi` —— MSI 格式，适合统一部署

从仓库的 **Releases** 页面获取（`v0.1.0` → `v0.5.0`）。当前版本说明：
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
   填充。`Ctrl+K` 是设置，所有快捷键都可以在里面改。
4. **文档是文件夹。**"另存为"选择一个新文件夹；整个文档可携带、可进
   版本管理。可导入 PSD/PSB（图层保留）、相机 RAW、HEIC、SVG 和普通
   图片，也能导出回 PSD：图像层保留名称、不透明度、混合模式与紧贴的
   裁剪框（变换、蒙版、剪贴链和图层效果烘焙进像素），组仍是组，调整层
   随合并图一起带走。

哪里感觉不对，先看
[docs/release-notes.zh-CN.md](docs/release-notes.zh-CN.md) 里如实记录的
本版已知缺口。

## 能做什么

- **绘画与修图** —— 压感画笔/橡皮（平滑、软边密度），模糊/涂抹/向前
  变形画笔，减淡/加深/海绵，颜色替换（四种混合模式、邻近/不连续、
  背景色板取样），历史记录画笔（从任意历史状态取源，带艺术历史容差），
  图案图章（项目里任何资产当瓦片、按文档网格平铺），背景橡皮擦（边缘
  感知：擦取样色、容差软衰减保住主体边缘），三模式斑点修复 + 仿制图章，
  内容识别填充，矩形/椭圆/套索/多边形套索/魔棒选区（羽化/扩展/收缩/
  色彩范围），ML 主体选择（内置 u2net full，离线、CPU 约 0.2 秒），多停靠渐变（含透明停
  靠）、形状、可反复编辑的文字（逐段样式、下划线/删除线、十五种变形
  文字预设）、裁剪、自由变换（含 Ctrl 拖角的自由扭曲）。
- **矢量路径** —— 钢笔画贝塞尔曲线，支持 PS 四种路径布尔（合并/
  减去/相交/排除）；路径面板存储命名文档路径；选区可追踪成可编辑
  路径、路径也能反向载入选区；路径可用任意画笔工具描边；路径形状
  带描边选项（对齐/虚线）——全部能力 agent 经同一套 ops 可脚本化。
- **修图引擎** —— 液化（滤镜 › 液化）：PS 完整工具条（向前变形、旋转、
  收缩/膨胀、左推、重建、平滑、冻结）作用于稠密位移场，笔画可重放；
  内容识别填充、内容识别缩放（接缝雕刻）与内容识别移动；内置 lensfun
  逐镜头标定库（1250+ 支镜头——畸变、色散、暗角校正）。
- **非破坏调色** —— 39 种实时、可蒙版的调整（曝光、曲线、带 HSL 混色
  器/颜色分级/参数曲线的 Camera Raw、模糊画廊——渐进/Field/Tilt-Shift/
  径向——、半调图案、非局部均值降噪、镜头暗角/校正/色散……），调整层
  不透明度即强度；直通组、剪贴蒙版、实时蒙版、图层锁定、PS 十种图层
  效果中的九种（.asl 样式库直接装载）；钢笔路径带锚点级编辑（路径选择/
  直接选择工具）。
- **印刷** —— CPU 上的完整 CMYK 管线：用系统已装 ICC profile 软打样
  （校样颜色 / 溢色警告）、油墨探针、CMYK TIFF / Adobe CMYK JPEG /
  印刷 PDF 导出。介质相对色度，与 Photoshop 默认一致。
- **深色** —— 16-bit PNG / EXR / Radiance HDR / DPX 文档全程浮点合成，
  且**上述 39 种调整在深文档上全部浮点直取**——16 位扫描端到端编辑、
  一步不退回 8 位精度（26 用例门逐位钉住）；8-bit 输出经确定性抖动落
  地；`.hdr` 与 10-bit 对数 DPX 读写都支持。
- **自动化** —— 每个文档都能端到端脚本化（见下）：MCP 服务带协作式
  取消（被取消的 24MP 任务 ≤44ms 内停下）与 zstd 打包传输；打开的
  编辑器还会实时采纳外部写入、绝不覆盖未保存的人工修改。
- **PS 结构化的扩展能力** —— Puppet Warp（ARAP 网格变形，op + 编辑器
  图钉工具，TS↔Rust 逐位一致）、波浪滤镜、27 种混合模式全量、混合颜色
  带、模糊画廊（场景 / 光圈带散景高光 / 移轴）、笔刷动态（种子抖动）、
  亮度蒙版、计算/应用图像、专色通道、主体蒙版会话（阈值 / 羽化 /
  加减）、图案定义、Photoshop 样式库往返（.asl 导出经 PS 自己的样式
  面板验证）、深色（16 位）文档行区间区域解码。
- **桌面精修工作区** —— 任意选区上的 选择并遮住：平滑 / 移动边缘 /
  对比 / 羽化，红罩实时预览，可应用回选区或烘焙成图层蒙版。

## Agent 循环

```bash
# 1. 脚手架
npx tsx src/cli.ts new demo/scene.compo --width 512 --height 512

# 2. 一批 ops 构建/合成（原子校验并保存）
npx tsx src/cli.ts apply demo/scene.compo demo/ops.json

# 3. 渲染
npx tsx src/cli.ts render demo/scene.compo -o out.png

# 4. 客观验证 —— 不需要视觉模型
npx tsx src/cli.ts probe demo/scene.compo --at 256,128 --region 0,0,512,512
```

项目格式见 [docs/format.zh-CN.md](docs/format.zh-CN.md)；代理编辑项目要
遵守的规则在 [AGENTS.zh-CN.md](AGENTS.zh-CN.md)。一个真实案例——对一款
已上线游戏的精灵条 QA 与图标变体——写在
[`cases/roguelike/`](cases/roguelike/)；素材属于美工团队、不随仓库分发，
所以其中的命令只在本地有这些资产时才能跑。

```bash
npm run demo                                # 用 ops API 端到端构建 sunset 演示
npx tsx src/cli.ts watch demo/sunset.compo  # 实时视图；另一个终端 apply 即时更新
```

## 开发

```bash
npm install
npm run typecheck   # 双目标：node (src/) 与浏览器 (editor/)
npm test            # 358 个测试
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
