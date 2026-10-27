# UI 任务套件 — 行业工作场景验收（2026-10-26，第 43 轮）

`npm run tasks:ui`（即 `node scripts/ui-tasks.mjs`）。需要 `npm run
editor:dev`（:1421）在跑。素材默认取自 `D:\PSD缩略图测试`（可用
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
