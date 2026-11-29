---
id: painted-portrait
kind: capability
status: done
family: draw-type
tool: compo_painted_portrait
ops: faceParse, portraitTone, portraitGlaze, fieldStrokes, portraitFeatures, portraitInk
ui: `compo painted-portrait <dir> [params.json] [--print] [--dry-run] [--preview]` and the MCP tool `compo_painted_portrait`
verify: compo recipe <dir> painted-skin-glaze
ps: Photoshop 没有这样的命令——照片变成手绘肖像是用手一笔一笔画的。这里肖像是从照片上量出来的（区域、作为低通场的明暗与颜色、头发的流向），落成一个个记得自己是怎么来的图层；只有眼睛才能从一张照片上读出来的东西，由人告诉命令。
---
# 照片 → 手绘肖像，一个批次

一条命令量一张照片，据它画出一幅肖像——明暗、颜色、笔触——每层带配方，结果几乎就是这张照片。它**不**描摹、也不复制照片：每个输出像素都是一个纯色图层的颜色乘以蒙版值，或者是一笔；照片只被读取用于测量，每个场都是它一片邻域的均值。

## 什么时候用

当一张照片要变成一幅留得住这张脸的手绘肖像：五官在它该在的地方、是它自己的样子，肤色是照片自己的肤色，头发是它自己的垂法——上面覆着笔触，看得出是画出来的。它就是 `demo/portrait.compo` 那条复刻线——手工做了十一天——做成一个批次。这条线 11-27 时的样子（一片片平涂的色调、从量出的形状重建的五官、贴在色块上的线稿；一张"位置对、却还是别人的脸"）只差一个开关：`glaze: false`。

## 三步上手

1. 把照片放进项目，作为位于文档尺寸的图像层，并给命令一个围着主体的解析框（`parseRect`）：解析器看到的只是一张 512² 的图，主体把它填满时解析得更干净
2. 如果有线稿——owner 画的也好，生成的也好——把它指给 `ink`：它被藏在画下面；哪里还有区域留给它描述，它就在哪里与色块对齐。它的文件从不被写
3. 运行 `compo painted-portrait <dir> params.json`，或 `compo_painted_portrait`。先用 `--print` 看批次（只打印不运行），用 `--dry-run --preview` 看结果（哪里都不保存）

作为 agent，一次调用：
`compo_painted_portrait { projectDir, source: "photo", parseRect: [180, 80, 1070, 1260], ink: "ink" }`。

## 它要你给什么

- `source` 是照片图层；它需要有解析结果，没有时、或者给了 `parseRect` 时，批次会跑一次
- `ink` 是线稿（见上）；`keepInkVisible` 让它在画之下继续显示
- `id`（缺省 `painted`）给图层起名：`<id>-cloth`、`<id>-hair`、`<id>-skin`，各带一层色阶；它们的罩染 `<id>-<region>-glaze`（`-v1…` 是明暗值层，`-rm`… 是罩染色层）；它们的 `<id>-<region>-strokes`
- `stages: { strokes, features, ink }` 选择跑哪些阶段；`seed`（缺省 7）是三个笔触层共用的那一个种子
- `glaze` 说细部画在哪里、怎么量：`false` 是 11-27 的那条线；`regions` 是它的一部分（`['skin']`：脸罩染，头发和上衣保留它们的色调层和线稿）；其余是内核的旋钮——`sigma` 与 `range`（低通）、`edge`、`step`、`levels`、`glazes: false`（只要明暗，一幅灰阶画）
- **测量找不到的东西，由你来给：** `jewellery`、`hueTint`，以及线稿规则的盒子 `inkRules`。罩染盖住的地方，照片自己的珠宝和衣物色相已经画进去了——只给落在它没盖住的区域上的东西
- 四个 op 各自可以单独使用，只要其中一个阶段——`portraitTone`、`portraitGlaze`、`portraitFeatures`、`portraitInk`

## 它是怎么画的

- `portraitTone` 对着照片量出三个区域（肤色、头发、上衣），铺下各自的底
- `portraitGlaze` 把一个区域画成**明暗值层加罩染**——像水粉里收拾一张脸的办法。照片的三个通道在区域内部被低通——五官**不挖掉**：眼睛、嘴唇、鼻孔正是相似度所在。这个低通是保边的：它抹平纹理，却让每一道深色的线保持自己的深。亮度变成一层层灰阶纯色层，蒙版是场在相邻两档之间的累计份额；每个通道相对于亮度的比值变成一层正片叠底（低于 1 时）和一层滤色（高于 1 时）。明暗 × 比值又是那个平滑过的通道——这些图层把平滑后的照片重现到 255 的一阶以内
- `fieldStrokes` 在它上面铺笔触，颜色是照片自己的色调、在落笔处量出来的：顺着发流的发丝、上衣上的长笔触，皮肤上是少数几笔宽而软的点彩——避开五官，也避开明暗转折快的地方
- `portraitFeatures` 与 `portraitInk` 只在还有事可做的地方运行：罩染没盖住的区域，或者测量找不到的东西。三个区域都罩染时，没有线可对齐——头发外沿勾一圈轮廓只会读成"抠图"——批次就不落线稿

## 容易踩的坑

- **那个框不是小事。** 解析整张照片，人像会丢掉一只耳朵，头发吞掉一侧肩膀。用围着主体的框，解析给出的标签与手工那次所用的逐像素相同
- **缺省值是在一幅人像上量的。** 换一张脸、换一种光、换一件衣服：阶段照跑，数字可能想改。每层都带配方，换一个参数重跑只差一个批次
- **一笔只有一个颜色，走完整条路径。** 光滑的皮肤上，细长的笔触读成皱纹；宽笔触横跨形体阴影时，把明与暗的平均色铺在两边（量过：下颌下方差 10–18 阶，下巴读成圆的）。所以肤色的点彩是宽的，并且避开五官、避开肤色明暗转得比 `skinDabs.slope`（每像素的亮度）更快的地方
- **"几乎一样"和"看得出是画的"是一对此消彼长的量。** 卡片的数字：肤色 0.92、头发 3.08、上衣 1.60 阶的平均差（手工那幅是 5.59 / 4.64 / 2.67）。冷读的评审给它相似度 83–89，手工那幅 64–65——但他们仍说"笔触太少，像磨过皮"。笔触越显，离照片越远——这是这条线自己的取舍（2026-11-29，owner 要的是"几乎一样"）：批次的笔触是量定的常数（`src/painted-portrait.ts` 的 `PORTRAIT_STROKES_GLAZED`）；要多看见手，用 `glaze: false` 回到 11-27 的线，或者单独跑这几个 op，自己给 `portraitTone` 的 `skinDabs`（`margin`、`slope`）和 `fieldStrokes` 的每一个数
- **大约要四十秒**（1424×1796；光区域就七秒），解析需要人脸解析模型（`models/face-parse-r18.onnx`，随安装包发布）——已经解析过的照片不需要

## 和 PS 的差别

Photoshop 没有照片到手绘肖像的命令；它有的是滤镜，而滤镜是把照片自己的像素滤成另一些像素。这里每一层都是纯色乘蒙版、或一笔——是色板颜色，从来不是照片的——每一层都说明是什么做出了它。

## 验证

```
compo recipe <dir> painted-skin-glaze
```

回答里是 `portraitGlaze` 和它量出的档与比值；`compo validate <dir>` 对批次造出的图层栈通过；笔触层的配方带着 `palette.from`，指向它量色调的那张照片。
