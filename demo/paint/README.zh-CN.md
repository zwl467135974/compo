# 人像上色管线（`demo/paint/`）

[English](README.md) | [中文](README.zh-CN.md)

`demo/portrait.compo` 里这幅画像是怎么来的，按运行顺序排列。整条管线遵守一条规则：
**照片只被读取用于测量**——每个输出像素都是色板色、遮罩值或笔画；从不复制照片的颜色。

| 阶段 | 脚本 | 写进项目的东西 |
|---|---|---|
| 测量 | `../parse-map.ts` | `demo/genesis-face/parse-labels.png`——人脸分割器的 19 类标签图，原生分辨率（约每个文档像素一个标签） |
| A 区域 | `a-regions.ts` | `images/skin.region.png`、`hair.region.png`、`cloth.region.png`——类别形状，补洞；所有边界吸附到照片的亮度阶跃（发\|肤、衣\|肤，以及外轮廓对白背景），吸附点串成轨迹、沿轨迹平滑后再栅格化；耳上方的发梢凹口补平；主体内未归属像素就近分配；所有区域在照片的底边和左右两条切边上硬切 |
| C 色调曲线 | `c-layers.ts` | `p-cloth`、`p-hair`、`p-skin`（不透明底层）+ `*-t1..t5` 色阶层：每层是区域实测的亮度→颜色曲线上的一个纯色，遮罩是平滑亮度场的累计份额（`images/<region>.t<k>.png`）；`p-skin-blush`（皮肤实测的红度异常）；亮度场本身存为 `images/<region>.field.png`；参数写入 `../genesis-face/paint-params.json` |
| E 五官 | `e-features.ts` | `p-features`——眉、眼（眼白上的睑影、睫毛带都是按照片逐列读出来的渐变）、鼻（鼻孔按实测的大小和深度）、唇（口线从中间向两侧追踪、平滑，嘴角处最深）、耳的色调、耳钉、项链、领口里的紫红内搭（布料实测的缺绿） |
| H 笔触 | `h-strokes.ts` | `p-hair-strokes`、`p-skin-strokes`、`p-cloth-strokes`——笔画：颜色取自同一套实测色板（离笔画亮度最近的色阶），方向是测出来的（发流取头发自身亮度的结构张量、按 10px 平均；皮肤笔触顺着明暗场的等值线，暗褶里不落笔）；同一个种子，同一批笔画 |
| G 线稿 | `g-ink.ts` | `line-art`——按几何与色块对齐（整理前的线稿保留为隐藏层 `ink-original`）；owner 的下颌线在原位重描成一条平滑曲线；两个耳盒之内不适用任何规则，owner 的耳廓线整条保留；`p-jaw-shadow`——这条线下方的柔和阴影 |

读图工具（不改项目）：`layer-sheet.ts`（每层单独摊在品红底上）、`pair-crop.ts` / `zoom.ts`（照片、线稿、画作任意倍数并排）、`ink-sheet.ts`（线稿摊在白底上——zoom 表的深色底上看不见笔画）、`ink-overlay.ts`（把线稿以单色叠在照片上：一条手绘线究竟落在哪）、`probe.ts` / `probe-labels.ts` / `sample.ts`（像素读数）、`calibrate.ts`（渲染 vs 照片，分区的 RGB 有符号差与绝对差均值）、`dump-px.ts`、`inspect-features.ts`。

运行：

```sh
npx tsx demo/parse-map.ts          # 一次（需要 models/face-parse-r18.onnx）
npx tsx demo/paint/a-regions.ts
npx tsx demo/paint/c-layers.ts
npx tsx demo/paint/e-features.ts   # --inspect 打印测出来的曲线
npx tsx demo/paint/h-strokes.ts    # 可选的种子参数
npx tsx demo/paint/g-ink.ts
npx tsx demo/paint/calibrate.ts    # 数值校验
npx tsx demo/restore-workbench.ts && npx tsx demo/live-look.ts   # 实时视图渲染
```

各阶段是确定性的（种子固定）：同样的代码给出同样的像素，重建前裁的读图和重建后可以
直接比。`demo/genesis-face/` 里带时间戳的读图和阶段预览不进 git；只有 op 要导入的
图层**源文件**和实时视图被跟踪。

## 已退役

`demo/coloring-*.ts`、`demo/selfiter-*.ts`、`demo/measure-eyes.ts`、
`demo/ear-stray-erase.ts` 是第一次上色尝试（矩形色块图层）。它们的图层已不在项目里，
运行会失败；留作记录——见 `docs/coloring-retrospective-2026-11-24.zh-CN.md`。

## 踩过的坑

- `@napi-rs/canvas`：`ctx.clip(path, 'evenodd')` 是空操作；带平移的上下文里
  `destination-in` 要么无效、要么擦光一切——先 clip 再画，轮廓必须是单一绕向的一条线。
  `updateLayer` 带 `clipTo: undefined` 会清掉残留的剪贴（一个曾被剪贴到皮肤层的图层，
  把吊坠悄悄裁没了）。
- `lib.ts` 的 `dilate` / `erode` 是精确的方形滤波；`blurField` 是 8 位（遮罩和 0..1 场），
  `gaussFloat` / `boxBlurF` 是全精度（任意场）。
- 逐扫描线各自吸附的边界是一把梳子：先把吸附点串成轨迹、沿轨迹平滑，再栅格化。
- 几何规则不能闭着眼扫过手绘线："主体边缘 6px 内的墨线移除"把 owner 的耳廓线剪碎了，
  耳廓线就落在这条边缘*上*。先用 `ink-overlay` 看这条线在照片上的位置。
- 流向要在区域自身的像素上测。照片的白色切边是一道很强的水平阶跃，离它约 30px 以内
  张量把每一笔发丝都转成了横带。
- 逐列追踪出来的线是台阶状的，而清晰的线会把柔和照片里藏着的台阶露出来：画之前
  平滑到远超它自身的分辨率。
- 评审的（或自己的）估计只是假设。改一个形状之前先读照片：`sample.ts` 读两列 × 20 行，
  多数争论就结束了。
