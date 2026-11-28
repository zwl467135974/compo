---
id: recipes
kind: capability
status: done
family: layers-blend
tool: compo_recipe
ops: fieldStrokes, toneBands, replaceImage
ui: 图层右键菜单 › 「配方…」
verify: compo recipe <dir> <layer>
ps: PS 不记得图层的像素是怎么做出来的：滤镜一用就过去了。这里图层带着它的配方，能读回再做一遍的批次。
---
# 配方：是什么做出了这一层，以及再做一遍

## 什么时候用

当一层是被 op 烘焙出来的，而你想知道是怎么做的——改一个数再做一遍，在另一个项目里做同样的东西，
或者看看画布上这一层是不是还是 op 写出来的那样。

## 三步上手

1. 问：`compo recipe <dir> <layer>`（或带 `layerId` 的 `compo_recipe`）——配方，以及 `rerun`，
   再做一遍这一层的 op 批次
2. 在批次里改你想改的——id 是新的（`<layer>-again`），种子是配方里的
3. 应用它：`compo apply <dir> ops.json`。一个新图层落在原来那层旁边

编辑器里，带配方的图层右键菜单里有 配方…：记录本身、复制为 op，对 色调分带… 和 顺着场铺笔触…
还有 重新打开…——用配方里的设置再开一次那个对话框，写入一个新的图层。对光栅变换的配方
（`warp`、`contentAwareScale`、`contentAwareMove`、`puppetWarp`、`cleanMatte`、
`applyLensProfile`），参数是一块可编辑的文本，另有 就地重跑——见第二条常见坑。

## 什么带配方

- `toneBands`、`fieldStrokes`：解析后的参数、种子，以及量到的结果（色调曲线、色板的色阶）
- 每一个只凭参数就造出一层像素的 op，都会被盖上 op 原样：`replaceImage`、`importImage`、`setStrokes`、
  `warp`、`contentAwareScale`、`contentAwareMove`、`puppetWarp`、`frequencySeparate`、`cleanMatte`、
  `softenBoundary`、`applyLensProfile`、`applyImage`、`calculations`、`faceRender`、`faceOutline`——
  记下的是这一层上最后一个这样的 op
- 编辑器的两个对话框，`by: "owner"`

没有配方的层是手画的，或者出自没留记录的操作。

## 常见坑

- **两类 op，两种重跑。** 读的是别的图层或文件的 op（`fieldStrokes`、`toneBands`、`replaceImage`……）
  重跑是精确的。变换图层自身像素的 op（`warp`、`cleanMatte`、镜头校正……）记下的是变换和它的参数——
  它的输入是项目更早的状态。把这样的批次交给当时那一层的副本，或者先用历史快照回去；直接交给现在这一层，
  变换的就是已经变换过的像素。回复里的 `rerunIsExact` 说明这个 op 是哪一种
- **光栅变换的配方能在编辑器里就地重跑。** 这六个——`warp`、`contentAwareScale`、
  `contentAwareMove`、`puppetWarp`、`cleanMatte`、`applyLensProfile`——记下自己读的是什么
  （`recipe.input`：文件、印记、当时的图层位置；格式 v26）。配方… 把它们的参数显示成一块
  可编辑的文本，旁边有 就地重跑 按钮。它找一份印记仍然对得上的文件——op 另写了新文件、
  把读过的留在原处时是文件本身（warp 与两个内容识别 op），op 改写了自己那个文件时是快照
  留下的副本（另外三个）——在上面跑 op 自己的那一步像素处理，参数按改过的来。参数照旧，
  图层逐像素地回来；改了参数，就是用那组参数跑的这个 op。记一步历史；配方变成 owner 的，
  带着新参数和同一个输入，所以还能再重跑。输入哪儿都没有时——op 之前没建过快照，或者配方
  是 v26 之前的、没有输入——对话框说明是哪种情况，什么都不写。输入文件是被引用的文件：
  卫生不会把它列出来。撤销交回的是位置、元数据和配方；像素以保存的文件为准，同 清理蒙版
- 批次用新的 id 是有意的：旧的那个被这一层自己占着
- 配方里只作为记录留下来的东西不会进批次——`toneBands` 量到的曲线、`fieldStrokes` 色板量到的色阶。
  op 会重新量，来源和种子相同，量到的就相同
- 笔画不是「做出一层」，所以不留配方：op 之后又被画过的层，记的还是那个 op

## 和 PS 的差别

PS 的滤镜一用就过去了：图层上没有任何东西说明是哪个滤镜、什么设置。这里图层说明是什么做出了它、
谁在何时跑的，再做一遍的批次只差一条命令。

## 验证

```
compo recipe <dir> <layer>
```

对于精确的 op，应用 `rerun` 然后比较：`compo probe <dir> --layer <new> --stats` 读出的数字与原来那一层相同。
