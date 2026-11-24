# 人像上色管线（`demo/paint/`）

[English](README.md) | [中文](README.zh-CN.md)

`demo/portrait.compo` 里这幅画像是怎么来的，按运行顺序排列。整条管线遵守一条规则：
**照片只被读取用于测量**——每个输出像素都是纯色、遮罩值或笔画；从不复制照片的颜色。

| 阶段 | 脚本 | 写进项目的东西 |
|---|---|---|
| 测量 | `../parse-map.ts` | `demo/genesis-face/parse-labels.png`——人脸分割器的 19 类标签图，原生分辨率（约每个文档像素一个标签） |
| A 区域 | `a-regions.ts` | `images/skin.region.png`、`hair.region.png`、`cloth.region.png`——类别形状，补洞，发\|肤与衣\|肤边界吸附到照片的亮度阶跃，所有区域裁在照片的底边直线上 |
| C 色调曲线 | `c-layers.ts` | `p-cloth`、`p-hair`、`p-skin`（不透明底层）+ `*-t1..t5` 色阶层：每层是区域实测的亮度→颜色曲线上的一个纯色，遮罩是平滑亮度场的累计份额（`images/<region>.t<k>.png`）；参数写入 `../genesis-face/paint-params.json` |
| E 五官 | `e-features.ts` | `p-features`——眉、眼、鼻、唇、耳部红调、耳环、项链 |
| G 线稿 | `g-ink.ts` | `line-art`——按几何与色块对齐（整理前的线稿保留为隐藏层 `ink-original`） |

读图工具（不改项目）：`layer-sheet.ts`（每层单独摊在品红底上）、`pair-crop.ts` / `zoom.ts`（照片、线稿、画作任意倍数并排）、`probe.ts` / `probe-labels.ts` / `sample.ts`（像素读数）、`calibrate.ts`（渲染 vs 照片，分区的 RGB 有符号差与绝对差均值）、`dump-px.ts`、`inspect-features.ts`。

运行：

```sh
npx tsx demo/parse-map.ts          # 一次（需要 models/face-parse-r18.onnx）
npx tsx demo/paint/a-regions.ts
npx tsx demo/paint/c-layers.ts
npx tsx demo/paint/e-features.ts
npx tsx demo/paint/g-ink.ts
npx tsx demo/paint/calibrate.ts    # 数值校验
npx tsx demo/restore-workbench.ts && npx tsx demo/live-look.ts   # 实时视图渲染
```

## 已退役

`demo/coloring-*.ts`、`demo/selfiter-*.ts`、`demo/measure-eyes.ts`、
`demo/ear-stray-erase.ts` 是第一次上色尝试（矩形色块图层）。它们的图层已不在项目里，
运行会失败；留作记录——见 `docs/coloring-retrospective-2026-11-24.zh-CN.md`。

## 踩过的坑

- `@napi-rs/canvas`：`ctx.clip(path, 'evenodd')` 是空操作；带平移的上下文里
  `destination-in` 要么无效、要么擦光一切——先 clip 再画，轮廓必须是单一绕向的一条线。
- `lib.ts` 的 `dilate` / `erode` 是精确的方形滤波；`blurField` 是 8 位（遮罩和 0..1 场），
  `gaussFloat` / `boxBlurF` 是全精度（任意场）。
