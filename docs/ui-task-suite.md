# UI 任务套件 — 行业工作场景验收（2026-10-26，第 43 轮）

`npm run tasks:ui`（即 `node scripts/ui-tasks.mjs`）。需要 `npm run
editor:dev`（:1421）在跑。素材默认取自本地测试目录（可用
`MATERIALS_DIR` 覆盖），按需暂存进 `tmp/ui-materials/`（dev 服务器
jailed 在仓库根，`?devfile=` 只能吃仓库内文件）。截图与台账落在
`scratch/ui-tasks/`。

## 设计原则（为什么这样出题）

1. **真界面，真手势**：每个动作都走真实 UI 通道——合成 PointerEvent/
   KeyboardEvent 打到与鼠标同一套处理器，菜单/对话框/滑杆全部真实点击。
   不从旁门调内部函数完成"任务步骤"（`__compo` dev 钩子只用于断言与
   等待，不用于代替操作）。
2. **真实素材，含瑕疵**：用摄影师/设计师真实交付物——相机 RAW（NEF）、
   多层 PSD、PSB（含锚点组结构），不是玩具图。
3. **客观判据**：每步的通过条件是可测的——画布像素差分、区域红色度
   （注入瑕疵→修复→量化的消除曲线）、manifest 结构断言、保存→重开
   逐位一致。不靠"看起来对"。
4. **行业任务链**，不是功能清单：每个任务是一个交付故事，串起 5-8 个
   功能点，任何一环断都过不了。

## 任务清单（7 项，3 行业）

| 任务 | 行业 | 素材 | 任务链 |
|---|---|---|---|
| retouch-raw-grade | 修图 | RAW_NIKON_D90.NEF | RAW 冲图 → 曝光调整层 → 保存 → 裁剪构图 → 保存 |
| retouch-icon-heal | 修图 | 游戏内-卡牌数字.psb | 注入瑕疵 → 斑点修复消除 → 撤销还原 |
| retouch-mask-paint | 修图 | 游戏内-弹窗.psd | 蒙版模式绘画隐藏局部 → 蒙版反相翻转 |
| art-poster-text | 美工 | 我超勇猛-物料五图横版.psb | 1920×1080 物料加标题字 → 自由变换排版 |
| art-recolor | 美工 | 极乐楼.psd | 全局色相 +140° 换色调 |
| design-psd-continue | 设计 | 游戏内-弹窗.psd | 接手他人工程：眼睛/翻转/移动 → 保存 → 重开逐位一致 |
| design-layer-ops | 设计 | 游戏内-卡牌数字.psb | 38 层工程：拖拽重排/成组解组/删除 |

## 台账语义

全部 PASS = "可用的成就"达成：修图师、美工、设计师最常用的那套操作
能在界面上真实走完。任何 FAIL = 还不可用。台账（含每项耗时与失败原因）
写入 `scratch/ui-tasks/ledger.json`。

## 套件首发即抓到的应用缺陷（当轮已修）

1. **斑点修复不刷新**：`finishSpotHeal` 直接写栅格瓦片，从不进
   dirtyTiles/失效合成 — 修完的像素要等下一次无关重绘才现身（预览圈
   同时消失，看起来"修了个寂寞"）。已修：预置 dirtyTiles +
   endStrokeVisual（不能走 strokeTilesUpdated——它会把 display 钉死成
   strokeDisplay，遮住后续 undo 恢复）。
2. **撤销/重做不重绘**：undo()/redo() 只更状态不 renderChrome — 用户按
   Ctrl+Z 画面不动，直到碰一下鼠标。已修。
3. **解组后 activeId 悬空**：解组删掉组 id 却不挪 active — 下一次删除/
   合并静默无效。已修：解组时把 active 移交第一个幸存子层。
4. **资产解码 ENOENT 永久拉黑**：导入 flush 期间读图层 PNG 会撞
   ENOENT，旧逻辑一次失败即永久拉黑该层（锚点合成图中招 → 整个画布
   空白）。已修：ENOENT 不计次（文件会落地），真解码失败 3 次封顶。

## 方法学备忘

- CDP 直连（spawn 本机 playwright chromium + WebSocket，零新依赖），
  模式抄自 browser-probe.mjs；`?devfile=` 要靠真实点击 `#wc-import`
  触发（boot 只认 `?project=`）。
- 每次 Page.navigate 都会清掉注入的页面态 — helpers 必须在 nav() 里
  重新注入。
- 锚点导入（PSD/PSB）默认只见"PS 合成图"，真实分层在隐藏组里 — 任务
  要么点亮组眼睛（锚点自动退场），要么直接在合成图上动手。
- 懒资产缓存只解码渲染闭包：选中的层若在隐藏组里永远不会解码，绘制
  类任务必须选"链上全可见"的层，或先 warmAssets + 等待该层解码。
- spot-heal 是异步观感（release 后填充），断言前 sleep ≥1.5s。

## 第 44 轮 — 高难场景三连（10 项全绿）

| 任务 | 行业 | 场景 |
|---|---|---|
| design-precise-cutout | 设计 | 精准抠图：卡牌 PSB 上 ML 主体选择（覆盖 64%）→ 选区转图层蒙版 → 主体核心像素保住、主体外全透明 |
| design-object-transplant | 设计 | 张冠李戴：把不相干的游戏图标导入不相干的日落照片工程（5→28 层）→ ML 抠图蒙版 → 自由变换移动+缩放移植（512→444px）|
| art-from-nothing | 美工 | 无中生有：白纸起步 → 渐变天空 → 大笔刷低硬度画云 → 椭圆太阳（像素精确命中前景色）→ 标题字 → 保存 |

套件硬化的同时抓到并修复的缺陷：

- **"选区 → 图层蒙版"只存在于命令面板**（Ctrl+P 才够得着）— 右键菜单和
  图层菜单都没有，美工从任何常规入口都找不到。已补进图层菜单 + 右键
  菜单（有选区 + 普通图像层时出现）。
- 套件工程性：`?devfile=` 与 `?project=` 组合导航、fit 视图黑边导致的
  "屏比≠文档比"采样陷阱（拖拽/采样一律走 toScreen/toDoc 锚定）、CDP
  evaluate/send 30s 看门狗（渲染进程挂死不再拖死整套）、每任务后自动
  git 还原 demo（失败任务的导入不再层层堆积）。


## 第 45 轮 — 全量可达性清查 + 真实委托任务卡

### 可达性清扫（scripts/ui-coverage.mjs）

把 7 个菜单的全部 43 个菜单项在真实 UI 上逐一点击，判据：对话框打开 /
合成变化 / 历史推进 / 状态变化，四者皆无记 NOTHING（可疑）。结果：
**43 项 0 NOTHING、0 错误**。清扫过程中抓到并修复：**alert() 阻塞渲染
主线程**（showError 换成队列式应用内错误对话框——此前一个错误弹窗能冻
结整个界面与全部自动化）。

### 委托任务卡（出题权交给行业，不给实现者）

出题依据：换天（Skyylum 换天全流程：蒙版、边缘融合、光线匹配）、
去路人（内容识别、纹理延续）、移花接木（PS教程网：对位、光照匹配）、
分层交付规范（前后对比 + PSD 分层 + JPG）。成品标准 = 客户/教程验收
口径，全部量化：

| 任务 | 委托 | 验收判据 |
|---|---|---|
| brief-sky-replace | 黄昏换夜空 | 天色变（采样 vs 夜空色）· 山体锚点不动 · 山脊无白边（最亮通道 ≤200）· 分层数增加 |
| brief-print-delivery | 印刷交付 | 导出对话框含 CMYK · CMYK 软打样入口可用 |

12/12 全绿。


## 第 46 轮 — 委托卡扩到 5 张（15/15）+ 剪贴守卫修复 + PSD 出口

新委托卡：

| 任务 | 委托 | 验收判据 |
|---|---|---|
| brief-tourist-removal | 移除闯入画面的路人 | 注入红色路人（红色度 170）→ 内容识别移除（→-8，无残迹）→ 改稿撤销还原（→170）|
| brief-light-match | 移植元素光照融入场景 | 剪贴式曝光调整后，移植元素与场景亮度比 1.03（标准 ±25%）|
| brief-psd-delivery | 分层 PSD 交付 | 导出对话框有 PSD 出口 → 引擎回读像素层全对上 |

本轮抓到并修复：**剪贴蒙版按钮拒绝调整层**（引擎的 clip 覆盖路径早就
支持，纯 UI 守卫 `kind !== 'image'` 误杀）— PS 的"调整层剪贴到下层"
是标准局部调色工作流，现已放开（仅组排除）。

记录在案的能力缺口（对照 PS 的真实差距，未修）：**PSD 导出把调整层烘
焙进合成图**，不写调整层记录 — 分层交付时客户在 PS 里看不到可编辑的
曲线/色相层。

工具栏 26 工具 + 面板 19 种调整的逐点清扫并入 ui-coverage.mjs：待办。


## 第 47 轮 — 缺口 #46 修复：PSD 导出写活调整层 + 清扫门扩到 82 项

- **#46 已修**：PSD 导出现在为 PSD 本身支持的类型写**活的调整层记录**
  （exposure/levels/curves/hue-sat/vibrance/brightness-contrast/invert/
  threshold/posterize/channel-mixer/photo-filter/selective-color），
  含剪贴（clipTo → clipped 标志）；引擎专属效果（模糊/颗粒/辉光…）
  仍烘焙并上报。写出的记录经 ag-psd 回读验证参数逐位正确（gamma 走
  ×100 定点，两位小数精度）。单测 102（新增调整层导出回读）。
- **清扫门扩到 82 项**：43 菜单 + 21 工具 + 19 种调整全部逐点过
  （工具=状态切换断言，调整=对话框打开+历史推进断言），0 NOTHING。
- 委托卡 brief-psd-delivery 断言收紧：全部层（含调整层）必须回读对上。


## 第 47 轮补 — 历史记录面板 + 文字缩放保真重排

- **历史记录面板**：状态栏"撤销 N · 重做 M"现在可点击 — 面板列出全部
  历史（当前态高亮、重做项带 ↷），点任意一步跳转到那一步（栈双向行走，
  落点精确）。差距清单第 4 项关闭。
- **文字缩放保真重排**：文字层自由变换提交后，字形按新盒尺寸**重排**
  （字号按比例、per-run 样式保留、PNG 重排），不再放大模糊的旧位图 —
  这是"可编辑文字层"的关键能力（差距清单第 1 项的第一步）。art-poster-
  text 任务永久断言：缩放后字号增长（48→105）且 PNG 更换。
- 清扫门最终覆盖：**82 项**（43 菜单 + 21 工具 + 19 调整... 实测 82 含
  工具栏 21 项与调整 19 项），0 NOTHING。


## Round 48 补 — 15/15 复验（含文字缩放重排断言）+ 安装包取证

全套 15 项在历史面板/文字重排合入后复跑 **15/15 全绿**。D5 取证落地：
`npx tauri build` exit=0，产出 **MSI 12.59 MiB + NSIS setup.exe 11.68
MiB** 自包含安装包（u2netp、相机打样表打进包内）。剩余未验：真机安装
运行（需要干净机器/VM）。

## 第 50 轮 — 矢量/钢笔基座：path 形状层 + 重排（16/16）

- **钢笔工具（P）**：点击落锚、橡皮筋预览（首锚方点提示可闭合）、回到
  首锚 / Enter / 双击三种闭合方式、Esc 取消。闭合即落**矢量形状层**
  （`shape.kind: "path"`，≥3 锚点、图层本地坐标、even–odd 填充 —
  凹多边形正确）。格式为加法扩展（docs/format.md 同步）。
- **形状层变换保真重排**：自由变换提交后形状层按新盒**重排几何**
  （顶点缩放、新 PNG、独立撤销步）——缩放是矢量级清晰而非重采样发
  虚；文字层同款契约（不可变光栅：每次重排写新 imageFile，撤销逐步
  干净回走）。
- **形状编辑对话框改造**：确定前零清单突变（取消无需回滚）；改色/宽高/
  圆角走同一条不可变重排路径 —— 修复了旧实现"改色后撤销像素仍是被改
  色"的覆盖写问题；path 显示锚点数。
- **顺手修复**：直线工具画不出水平/垂直线（零高/宽盒被拒）——线盒补
  到 1px。
- 光栅化器拆到 `editor/src/shape.ts`（纯模块：形状工具、编辑对话框、
  变换重排、PSD 导入 worker、Node 单测同一几何源；worker 不再拖入整
  个 tools2d）。
- **新任务卡 design-pen-vector**（第 16 张）：白纸勾 4 锚点菱形 → 闭
  合断言（path 层、4 锚点、中心=前景色）→ Ctrl+T 放大断言（imageFile
  更换 = 重排铁证；扫描线过渡 ≤4px = 视觉锐利）→ 双击改色 + Ctrl+Z
  回色。**16/16 全绿**。

## 第 51 轮 — 文字加强：段落排版深水区（17/17）

- **段落框（段落文字）**：文字工具在空白处**拖拽**先画出虚线段落框
  （PS 语义），文本在框宽处贪心换行；单击仍是点文本（按画布边缘换行）。
- **对齐/行距/字距全部真实现**：TextSpec 的 align（左/中/右）与新增
  lineHeight（行距倍率，缺省 1.25）、letterSpacing（px，可为负）落到
  选项栏（对齐三键 + 行距 + 字距），打开中的会话实时重排，重编辑回显。
  排版数学拆成纯模块 `editor/src/text-layout.ts`（换行/对齐/行距/逐行
  样式，Node 可测）；光栅化经 ctx.letterSpacing（Chromium 99+，无此属
  性的引擎优雅降级为 0）。
- **变换重排同步缩放排版参数**：Ctrl+T 后的重排把段落框宽/字距一起按
  比例缩放，否则新光栅仍按旧框宽换行。
- **文字重编辑改为不可变光栅**：写新 imageFile（与形状/文字重排同契
  约），修复"编辑文字后撤销、像素仍是新内容"的原地覆盖缺陷。
- **修一个真机才暴露的 UX 缺陷**：文字编辑器打开时点选项栏（对齐/行距
  等）会被 mousedown-outside 误提交——铬区（选项栏/工具栏/菜单/面板）
  现在豁免，PS 语义（改样式不打断输入）。
- **PSD 导出文字层写活文本记录**：内容（\r 行界）、PS 字体全名（CSS
  family→PostScript 映射）、字号、填充色、对齐（justification）、行距
  （leading=字号×倍率）、字距（tracking=px/字号×1000‰）、逐 run 样式、
  段落框 bounds——Photoshop 里文字仍是可编辑对象（可能提示重绘）。
  单测回读逐项对上。
- **新任务卡 art-text-layout**（第 17 张）：拖框 400px → 22 字长句自动
  换行（行剖面 4 墨水带）→ 行距 1.8（带间距 71≈72px）→ 居中（墨水中
  心=框中心）→ 双击重编辑改右对齐（右缘 492≈500，imageFile 更换）→
  Ctrl+Z 回居中。**17/17 全绿**。

## 第 52–54 轮 — 债清 + 排版深水区收尾 + 锚点级编辑（20/20）

- **第 52 轮（代码债）**：外部修改监视的原生 `confirm()` 换成应用内对话
  框（promptText 家族，Enter/Esc 可答，防重入）。挖出并修掉两个**人机协
  作真缺陷**：① 守卫路径在比较前推进基线——自动保存 4s 静默窗内落到的
  agent 外写被**永久吞掉**（基线已更新不再重检）；② 自动保存落盘前不校
  验磁盘基线——会**静默覆盖** agent 刚写的清单。现在 saveAndSync 落盘前
  比对 mtime，漂移则拒存（内存保住人的修改）并让路给询问。新任务卡
  agent-conflict-guard（第 18 张）双向验证「保留我的/采用磁盘版」——
  原生 confirm 时代自动化完全测不到这条路径。
- **第 53 轮（排版余量）**：**直排**（竖排列右→左，行距作列距，PSD 导出
  orientation=vertical）；**路径文字**（钢笔路径层激活时文字工具点路径即
  沿线排字，字形按切线旋转，弧长行走，溢出隐藏——纯函数 layoutOnPath
  可单测）；**粗/斜体伪样式**（B/I 按钮，canvas 速记 + PSD
  fauxBold/fauxItalic）。变换重排同步缩放路径点。Canvas2D 无法控制
  OpenType 特性开关（连字随字体默认 shaping 生效）——如实记录为引擎
  边界。新任务卡 art-text-deep（第 19 张）：直排 2 列右深左浅（13/7 字）
  ✓ 粗体墨量 724→1062 ✓ 路径文字沿段 5788 墨点 ✓。
- **第 54 轮（锚点级编辑 + 贝塞尔）**：钢笔**按住拖拽拉对称手柄**画贝塞
  尔曲线（de Casteljau 自适应拍平后走 even–odd 填充，≤0.25px 平度）；
  激活路径层可见锚点/手柄，**拖锚点**（手柄随迁，重定基新墨水盒，不可
  变重排）、**Alt+点删锚点**、**点线段插锚点**（曲线上用 de Casteljau 劈
  段，两半各自带手柄——插点不拍平曲线）。挖出并修掉**撤销快照顺序缺
  陷**：锚点编辑先变形成员再进重排（内部快照取在变形后）→ 撤销恢复的
  是已变形状态；现在快照在 pointerdown 取、贯穿到 pushManifestHistory。
  新任务卡 design-anchor-edit（第 20 张）：4 锚点全带手柄 ✓ 拖锚重排
  （doc y 150→80，新光栅）✓ Alt 删 4→3 ✓ 撤销 →4 ✓ 曲线插点 →5 保
  手柄 ✓。
- 单测 175（直排列序/弧长切线/贝塞尔拍平填充/劈段保形/手柄加载器校验/
  PSD orientation+faux 回读），20/20 任务，清扫 83 项 0 NOTHING。

## 第 55 轮 — 借鉴 Compositor 1.5.10/1.5.4：对齐分布 + 线型 + 裁剪比例（22/22）

参考库已更新至 v1.5.11（本地 +113 提交分析，见 ROADMAP R55 段）。

- **对齐与分布**（移植 LayerAlign，MIT）：纯几何模块 `editor/src/align.ts`
  （6 种对齐 + 4 种分布，Node 单测）。DocumentModel 侧按 **墨水盒**（经
  TreeRenderer 的文档空间光栅——与 PSD 导出同机；文字层按字形而非画布盒）
  计算移动单元：所选层各自动、所选组整体（组内层随组）；对齐目标 =
  活动选区 → 单项时画布 → 否则全体包围盒；偏移取整、单步撤销。入口：
  移动工具栏「对齐/分布」面板（10 格图标，不足项禁用）+ 图层菜单 10 项。
- **直线工具线型**（对齐 Compositor 1.5.4 的 line-style）：宽度
  （1..5000）/ 实线·虚线·点线 / 齐平·圆头·方头（点线强制圆头），光栅
  化为弧长判式（on 3w off 2w；点线短窗 + 圆头闭合为圆点）。选项栏 +
  形状对话框 + 变换重排同步缩放线宽。
- **裁剪比例**：自由/画布/1:1/4:3/3:4/16:9/9:16/2.39:1/自定义(w:h)，
  约束在拖拽内取较大轴适配、居中保持；**实时预览首次上线**（此前裁剪
  拖拽看不到框，预览按比例镜像约束）。
- 新任务卡 2 张：design-align-distribute（3 矩形多选 → 等间距间隙
  149/148 → 左对齐 x 全等 → 撤销还原）、art-line-crop（8px 圆头虚线
  墨量 360/620 与圆头越起点 → 1:1 裁剪 420×420 → 撤销还原）。22/22。
- 单测 +4：对齐偏移/分布中心/等间距/少于三项不动；线宽行覆盖/虚线
  断续/圆头越端/点线强制圆头；加载器 lineWidth/Style/Cap 校验。

## 第 56 轮 — 借鉴 Compositor 1.5.5：RGB 色散 + Channel Pack（24/24）

- **RGB 色散**（移植其光谱色散内核到 CPU）：调整层 `rgb-split`
  {amount 0..200, radial, blur 0..100}。每像素沿分裂轴做 14 点光谱采
  样（蓝端→绿→红端，smoothstep 权重 + 逐像素抖动防条带），拖影双向
  9 点；线性=横向分裂，径向=从中心按距离扇出（中心锐利）；边缘延伸
  采样、预乘全程。硬边扇出成连续光谱而非三份拷贝。面板入口（选项+
  对话框滑杆+径向开关）。
- **Channel Pack 导出**（游戏材质贴图）：导出对话框新增
  `Channel Pack（RGBA 打包）`——R/G/B/A 各取一层亮度（Rec.709）或黑
  /白，层名 r/red/metallic 等自动预选（Compositor 启发式，alpha 缺省
  白=不透明）。**PNG 手写编码**（src/channel-pack.ts，双目标）：画布
  存储是预乘的，alpha=0 处颜色会丢——打包贴图恰恰需要保住；手写
  IHDR/IDAT（zwrap zlib）绕开画布。任务卡端到端解 PNG 断言四通道逐
  值相等。
- **顺手修两个真缺口**：① 调整面板下拉是静态 HTML——sharpen/降噪/
  镜头校正/去色差/去紫边/暗角校正/校准 7 种调整**引擎有、面板无入口**
  （可达性缺陷），全部补上（清扫 19→27 项调整）；② **右键「重命名」
  一直是坏的**——菜单打开时的 notify 重建面板行，捕获的行元素已脱
  挂，输入框插进游离节点不可见；改为点击时重查。
- 新任务卡 2 张：retouch-rgb-split（黑白硬边 → 暗侧蓝 fringe
  [0,39,193]/亮侧 [70,224,255]、远端无损、径向中心锐利
  [255,255,255]）、game-channel-pack（r/g/b/a 四层按名预选 → 打包
  PNG 解出 RGBA=[200,150,100,220]）。24/24。
- 单测 +3：光谱扇出（暗侧蓝倾/亮侧丢红/径向中心锐）、加载器校验、
  手写 PNG（alpha=0 处颜色保住 + 亮度平面）。

## 第 57 轮 — 借鉴 Compositor 1.5.4：PDF 导入（25/25）

- **PDF 导入（每页一层）**：pdfjs-dist（纯 JS、无原生依赖，符合"人人
  可跑"底线；worker 经 Vite 资产打进包内，无运行时下载）。页面按
  **300 DPI**（pt×300/72）光栅，单页像素上限 12MP（A4≈8.7MP；海报级
  大页按上限反推缩放，允许低于 72dpi——内存预算优先）。进已有画布时
  每页适配画布（与图片导入同语义）；无工程打开时按第一页 300dpi 尺寸
  建文档。渲染核心 `editor/src/pdf-import.ts` 工厂注入（浏览器 DOM
  canvas / Node napi 共用），浏览器装载器 `pdf-import-ui.ts`（现代
  构建 + worker URL，失败回落主线程渲染）。
- **引擎顺手升级**：src/pdf.ts 写码器泛化为 `encodePdfPages`（N 页
  Kids 树；单页 encodePdf 委托之）——修掉了 Kids 引用缺空格的拼接
  bug，也为未来多页导出铺路。
- **依赖**：pdfjs-dist 6.4（+安装包体积约 1MB 级，自包含不变）。
- 新任务卡 design-pdf-import（第 25 张）：夹具脚本生成两页红/蓝 PDF →
  经真实导入按钮 → 每页一层（5→7）→ 适配画布宽 512 + 纵横比 1.5 →
  顶层蓝页墨水逐通道对上。25/25。
- 单测 +1：多页写→pdfjs 读回（页数/MediaBox）+ 300dpi 缩放钳制（海
  报页低于 72dpi 但守住 12MP）。像素级渲染断言在浏览器端任务卡（napi
  canvas 在 pdfjs render 内会原生段错误——纯测试环境问题，已记录）。

## 第 58 轮 — 借鉴 Compositor 1.5.6：GIF 图层（26/26）

- **GIF 图层（v7 帧动画，lean 版）**：手写双目标编解码器 src/gif.ts —
- 解码（LZW 变宽码、隔行四趟、局部色表、透排、处置 0-3 合成、NETSCAPE
- 循环）与编码（median-cut 量化：颜色数 ≤255 时精确调色板、5-bit 最近
- 色缓存、全帧描述符+处置 2、逐帧延时、循环扩展）零依赖纯 TS。Compositor
- 靠 ImageIO/CoreGraphics，我们的人人可跑底线要求 CPU 纯实现——该文件
- 即规范。**互操作验证抓到真 bug**：NETSCAPE 应用块缺 11 字节长度前缀
- （自己写的解码器同构地错所以能自 round-trip，Chromium 拒收）；修复后
- 浏览器 createImageBitmap/ImageDecoder 均解，Windows 系统自带 200 帧
- 动画亦能解。
- **manifest v7**：层上 animation{frames[], loopCount}，帧全物化为全画布
- PNG（导入时把增量合成好）；imageFile 镜像 frames[0].file——旧读取器静
- 止渲染首帧、CLI/probe/MCP 确定性帧 0。合成器加 animationFrame 帧选择
- 钩子（live 播放与导出走钩子，普通渲染不走）。
- **编辑器时间轴条**：播放/暂停（一个时钟按各自时刻表驱动全部动画图
- 层）、缩略图点帧走画布、逐帧重定时（秒）、复制帧/删帧——全部 withUndo
- 可撤销。导出对话框新增 GIF：顶层可见动画层为时间轴，编辑器与
- compo render -o out.gif 共用编码器。
- **op 面**：addLayer.imageSource=.gif 一发导入；setLayerAnimation 整块
- 替换（重定时/删帧/复制=数组编辑），updateLayer 拒改 animation 保镜像
- 不变量。
- 新任务卡 design-gif-timeline（第 26 张）：冷启动 devfile 导入 4 帧弹跳
- 球 → 画布按 GIF 建尺寸 + v7 + 延时/循环断言 → 点帧球移动 → 重定时
- 500ms → 复制/删帧 → 播放推进 → 导出后用浏览器原生 ImageDecoder 回读
- （帧数/延时/球位置逐帧对上——Chromium 与我们编码器一致性双重证明）。
- 单测 +6：编解码 round-trip（奇尺寸/透排/延时/循环）、median-cut 容差、
- 夹具解码（球位置/透排/不均延时）、loader v7 校验、ops 导入+编辑+剥离、
- renderProjectGif 逐帧走查。夹具 demo/bounce.gif 入库（824B）。

## Round 59 — borrowing from Compositor 1.5.7: Lens Effects CPU cut (27/27)

- **lens-effects adjustment layer**: five optics in one type — anamorphic
  flare / starburst / mist / prism / bokeh — each made from the picture's
  own light in linear light. src/lens-effects.ts is a pure-CPU float-plane
  port of the LensEffects.swift optics (the runs-for-everyone floor rules
  out CoreImage/Metal): squeeze streak → anisotropic separable gaussian,
  big σ via downsampled proxies, O(n) monotonic-deque morphology, the
  >0.95 threshold path measuring a light's size and solidity against the
  picture's own peak, aperture discs (round/hexagon/oval/cat's eye +
  rim) convolved on a radius-scaled proxy.
- **The dialog is Compositor's one-dialog model**: an effect dropdown,
  each optic's own sliders (threshold always); bokeh gains a shape
  select, prism a both-ways toggle.
- Card retouch-lens-effects (27th): dark scene + a 12px lamp → anamorphic
  blue-coated streak (B 29>R 22, off-row clean) → starburst discriminates
  (167 vs 75) → bokeh disc holds (320 vs 72) → effect selection survives
  the dialog close. 27/27.
- Unit +7: each effect's optics asserted numerically + loader gates +
  applyAdjustment dispatch (131 tests).

Lesson: **effect sizes are proportions of the longer side** — on a small
canvas a lamp must keep its real proportion (12px of 400; a 40px \u201clamp\u201d is a
softbox and every streak smears), and starburst's default angle is 15° —
zero the angle or probe along the 15° axis.

## ② 第一步实验 — 2026-11-11 全量跑通（27/27 USABLE）

桌面采用门的第一步（agent 驱动真实任务过 GUI）在自研套件上完整走了一遍：
首轮 **15/27**，逐项根因分析后终轮 **27/27 全过**。修掉的东西分三类：

**应用缺陷（真 bug，测试抓到）**
1. **浏览器里 psb 导入全坏**：蚂蚁消除 psb 解析直接报 "process is not
   defined"——`src/psd.ts` 的 `process.env.COMPO_PO_DEBUG` 调试守卫在
   编辑器的导入 worker 里炸了（warp 智能对象走 readPsdPlanes 恰好命中）。
   同类五处 `src/atn.ts`（COMPO_ATN_TRACE）一并修掉：双目标模块里
   `process` 一律 `typeof process !== 'undefined'` 守卫。**引擎侧测试
   （node）永远看不见这类缺陷**——只有真浏览器 GUI 路径能抓到，这正是
   ②第一步存在的意义。
2. 顺带的已知环境项：vite 依赖预打包缓存陈旧会让 pdfjs 动态 import
   404（"Failed to fetch dynamically imported module …/pdfjs-dist.js"）——
   重启 dev server（必要时清 node_modules/.vite）即愈，非应用缺陷。

**测试手势陈旧（应用是对的，PS 语义）**
3. 文字提交：裸 Enter 自 2026-11-09 起是换行（IME 安全：Ctrl+Enter 才
   提交，占位符里写明）——套件四处手势改 Ctrl+Enter。
4. 双击语义：✗37 审计后双击**名字 = 重命名**、双击**缩略图 = 打开编辑
   器**——套件两处改点缩略图。

**套件健壮性**
5. brief-psd-delivery 的 composite 就绪等待在全量连跑下超时、单跑必过
   ——负载相关抖动，非缺陷；后续给等待加宽限即可。

**摩擦清单（本轮真实新增）**：无新增交互缺口——27 项任务链（含 RAW 冲
图、PSD/PSB 导入、PDF 导入、GIF 时间线、钢笔矢量、贝塞尔锚点、对齐分
布、通道打包、镜头光效、CMYK 交付、外部变更冲突询问）全部走通，说明
修图/美工/设计三行业最常用操作在界面上已达"可用"线。摩擦清单的下一批
输入应当来自②的第二步：真人试点。
