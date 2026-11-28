---
id: painted-portrait
kind: capability
status: done
family: draw-type
tool: compo_painted_portrait
ops: faceParse, portraitTone, fieldStrokes, portraitFeatures, portraitInk
ui: `compo painted-portrait <dir> [params.json] [--print] [--dry-run] [--preview]` and the MCP tool `compo_painted_portrait`
verify: compo recipe <dir> painted-skin
ps: Photoshop 没有这样的命令——照片变成手绘肖像是用手一笔一笔画的。这里肖像是从照片上量出来的（区域、色调曲线、五官、头发的流向），落成一个个记得自己是怎么来的图层；手的那部分，是人从某一张照片上目测读到、再告诉命令的东西。
---
# 照片 → 手绘肖像，一个批次

一条命令量一张照片，据它画出一幅肖像——区域、色调层、笔触、五官和线稿，每层带配方。它**不**描摹、也不复制照片：每个输出像素都是一个色板颜色、一个蒙版值或一笔。

## 什么时候用

当一张照片要变成一幅平涂的手绘肖像，画风是项目里那幅示例人像的画风：一片片色调、看得见的、顺着形体的笔触、从脸上读出来的五官、贴在色块上的线稿。它就是 `demo/portrait.compo` 那条复刻线——手工做了十一天——做成一个批次。

## 三步上手

1. 把照片放进项目，作为位于文档尺寸的图像层，并给命令一个围着主体的解析框（`parseRect`）：解析器看到的只是一张 512² 的图，主体把它填满时解析得更干净
2. 如果有线稿——owner 画的也好，生成的也好——把它指给 `ink`；它被读取、与色块对齐，从不被写。没有线稿时只勾轮廓和领线
3. 运行 `compo painted-portrait <dir> params.json`，或 `compo_painted_portrait`。先用 `--print` 看批次（只打印不运行），用 `--dry-run --preview` 看结果（哪里都不保存）

作为 agent，一次调用：
`compo_painted_portrait { projectDir, source: "photo", parseRect: [180, 80, 1070, 1260], ink: "ink" }`。

## 参数怎么选

- `source` 是照片图层；它需要有解析结果，没有时批次会跑一次
- `ink` 是要对齐的线稿；`keepInkVisible` 让它在对齐后的线之下继续显示（缺省隐藏——它的文件从不被碰）
- `id`（缺省 `painted`）给图层起名：`<id>-cloth`、`<id>-hair`、`<id>-skin`、`<id>-features`、`<id>-ink`，连同各自的色阶与笔触
- `stages: { strokes, features, ink }` 选择跑哪些阶段；`seed`（缺省 7）是三个笔触层共用的那一个种子
- **测量找不到的东西，由你来给：** `jewellery`（宝石、坠子、链子和它的挂坠）、`hueTint`（领口下一件有自己的色相的衣服，一个盒子），以及线稿规则的盒子 `inkRules`（`keep`、`remove`，以及到哪里找下颌线）。它们是从照片上目测读出的点。不给，这一阶段就没有它：没有珠宝、没有色相；没有 `ink`，就没有对齐
- 其余都是内核的缺省值，在人像线上量出来的。三个 op 各自可以单独使用，只要其中一个阶段——`portraitTone`（`regions` 是边界测量，`levels` 是色阶）、`portraitFeatures`（用 `features`、`ears` 选择）、`portraitInk`

## 容易踩的坑

- **那个框不是小事。** 解析整张照片，人像会丢掉一只耳朵，头发吞掉一侧肩膀。用围着主体的框，解析给出的标签与手工那次所用的逐像素相同
- **缺省值是在一幅人像上量的。** 换一张脸、换一种光、换一件衣服：阶段照跑，数字可能想改——一条曲线的色阶、边界可以移动多远。每层都带配方，换一个参数重跑只差一个批次
- **笔触取色调层自己那条曲线。** 笔触层传的是 `palette: { curve }`；从照片重新量一份色板，会偏离它之下的色板块，每一个点画都看得出来。肤色的笔触还避开褶皱（`toneBelow`）和五官（`skin-dabs` 区域）
- **大约要半分钟**（1424×1796；光区域就七秒），解析需要人脸解析模型（`models/face-parse-r18.onnx`，随安装包发布）——已经解析过的照片不需要
- **它给出的是这条画风的肖像。** 冷读 op 画出的肖像，在工艺上与手工版本持平，并点出这条线一直弱的地方：嘴角的笑、眼线的分量、下颌的轮廓。那是内核接下来的活，不是命令的

## 和 PS 的差别

Photoshop 没有照片到手绘肖像的命令；它有的是滤镜，而滤镜滤的是照片自己的像素。这里照片的像素没有任何一点进到输出里，每一层都说明是什么做出了它。

## 验证

```
compo recipe <dir> painted-skin
```

回答里是 `portraitTone` 和它量出的曲线；`compo validate <dir>` 对批次造出的图层栈通过；笔触层的配方带着 `palette.curve`，指向它之下那个色调层。
