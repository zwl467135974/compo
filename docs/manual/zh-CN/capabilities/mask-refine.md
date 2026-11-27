---
id: mask-refine
kind: capability
status: done
family: selection-mask
op: refineMask,setMask
ui: `选择 › 选择并遮住…`（吸附边缘、黑白视图、像素缩放）；`图层 › 面部绘画… › 解析类别`
verify: compo probe <dir> --at x,y
ps: PS 的「选择并遮住」、「选择 › 修改」和「选择 › 羽化」作用在图层蒙版上；agent 以 op 的形式跑同一批内核。
---
# 精修蒙版：refineMask

## 什么时候用

已经有了一个蒙版——或者图层自身的透明区域就是那个形状——而边缘不对：太硬、有斑点、离主体差几个像素、没有落在图像的边缘上。这是 agent 手里的「选择并遮住」和「选择 › 修改」；编辑器里同一批内核在对话框中运行。

## 三步上手

1. 建立蒙版：用任意来源的 `setMask`，或者让 `refineMask` 从图层自身的透明区域开始
2. 对该图层执行 `refineMask`——`expand`、`smooth`、`shiftEdge`、`contrast`、`feather`、`guided`、`snap`、`invert`，按这个顺序依次应用
3. 读回执：蒙版的 `reveal` 和它的 ASCII 示意图；再用 `compo probe` 取精确像素

## 参数怎么选

- `expand`——正值为扩展、负值为收缩，以 128 为阈值（二值；要软边就之后再羽化）
- `smooth`——开运算 + 闭运算的半径：斑点消失，孔洞闭合
- `shiftEdge`——在软蒙版上 ±像素；`contrast`——大于 1 的 S 曲线增益，把过渡带锐化
- `feather`——像素，三遍盒式模糊 ≈ 高斯
- `guided: { radius, edgeThreshold? }`——边界处处变软，只有跨过强图像边缘的地方除外（Sobel 亮度，默认 120）
- `snap: { radius, edgeThreshold? }`——在半径之内，轮廓移到它够得着的图像边缘上：过头的被拉回，不足的长出去，够不着边缘的地方不动
- `setMask { id, faceParse: { from?, classes } }`——把解析过的照片的某个类别做成蒙版：解析器 19 个标签的名字（`skin`、`hair`、`lBrow`、`rBrow`、`lEye`、`rEye`、`lEar`、`rEar`、`nose`、`uLip`、`lLip`、`neck`、`cloth`、`earRing`、`glasses`、`necklace`、`hat`、`background`），并集 `lips` 与 `mouth`（整个嘴部——口腔内部加两片唇），或标签数字。名字跟着模型真正写出的标签走（量过：12 是上唇、13 是下唇、14 是脖子、16 是衣服）

## 常见坑

- `guided` 和 `snap` 读图层自身的像素，图层有旋转时拒绝执行
- `snap` 在轮廓移动过的地方把边缘变硬：先吸附后羽化，不要反过来
- 类别蒙版需要先解析：对照片图层执行 `faceParse { id }`
- ASCII 示意图只有 32 列宽：1 像素的误差在里面看不出来——要紧的边缘用探针或渲染一个局部放大图
- `expand` 和 `shiftEdge` 是两个不同的命令：前者是二值的（选择 › 修改），后者保留软值

## 和 PS 的差别

命令相同；顺序是固定的，而不是在对话框里一步步走；边缘感知羽化和吸附读的是图层自身的像素，不是合成图。

## 验证

```
compo probe <dir> --at x,y
```

`refineMask` 和 `setMask` 的回复带蒙版的显现比例、外接框和 ASCII 示意图；`compo apply --dry-run --preview` 在保存之前就把结果显示出来。
