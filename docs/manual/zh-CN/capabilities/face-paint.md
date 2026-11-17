---
id: face-paint
kind: capability
status: done
family: draw-type
tool: compo_face_paint
ui: 编辑器的「面部绘画…」面板（工具菜单 / 命令面板）
verify: `npx tsx scripts/genesis-face-grid-compare.ts`（逐格 ΔE 网格 + 热图，
    门槛 mean ΔE ≤ 15）+ `compo probe` 探拟合区
ps: 参照照片画人像；区别——读取是密集的（抠图+场+调色板+光拟合+实测轮廓），
    画完全由我们自己的管线生成（零照片像素），且每一笔都是可重放的笔画
    数据——柔化 pass 也是（v16 卷积记录）。
---
# 面部绘画：读取照片，画出脸来

## 什么时候用

把参考照片变成一张画出来的脸：照片的色调、光落点**和几何**都被测量并
拟合成参数；画本身由我们自己的管线生成（几何 → 明暗 → 五官 → 规划
笔画）。闭环：读取 → 拟合 → 渲染 → 规划 → **格子对比** → 纠正 → 重渲染。

## 四个 op（经 compo_face_paint 一个原子批次）

1. **`faceFit { id }`** — 照片图层的密集读取：抠图（u2net）、掩码低通场、
   调色板（肤/发亮度百分位 + 实测发冠高光档 + 背景 `paper` 色调）、
   光落点网格（对自家渲染器两阶段阻尼拟合）、几何（有原生 CLI 时 YuNet
   行，纯 TS 回退），以及**实测轮廓表**（v15）——`outline`（脸部逐行
   半宽，中心向外走 + 内部五官桥接）、`hairHalf`（发幕轮廓，matte ∧
   照片暗色双门控）、`hairDens`（实心发体 vs 底部可透视发丝）、
   `earBand`（耳朵露出的行带与哪一侧）→ 存为层的 `faceFit`（格式 v15）。
   输出零照片像素。
2. **`faceRender { id, into }`** — 把拟合脸渲染进 `into` 的光栅。解析
   管线 × 拟合参数 × 实测表——这张脸是**这个人的**，不是模板的。
3. **`planStrokes { id, into, seed }`** — 笔画规划器把细节笔画追加进
   `into` 的 `strokes`（笔画即数据）：发丝（场采样色——亮场里照片自身
   色调优先；轮廓钳位）、`hairLocks` 发缕组叠加、飞丝（细而深的丝）、
   眉、睫毛簇、虹膜、唇部高光。同种子 = 同计划。
4. **`faceDetail { id, into, regions?, scale? }`** — 局部高精度重绘：以
   `scale`× 重渲染整帧，把指定区域（`eyeL eyeR earL earR mouth nose`）
   盒平均回写底图——五官关键处获得子像素平滑，区域外一字不动。
5. **`softenBoundary { id, from? }`**（v16）——软焦 pass：小模糊记录沿
   **实测**轮廓边行走（同一批 v15 表），经共享卷积内核物化；记录持久在
   图层的 `conv`——收尾 pass 也是数据，像笔画一样可重放。

```json
[
  { "op": "faceFit", "id": "photo" },
  { "op": "faceRender", "id": "photo", "into": "paint" },
  { "op": "faceDetail", "id": "photo", "into": "paint", "regions": ["earL", "earR", "mouth"], "scale": 3 },
  { "op": "addLayer", "layer": { "id": "strokes", "kind": "image" } },
  { "op": "planStrokes", "id": "photo", "into": "strokes", "seed": 20261117, "hairLocks": 12 },
  { "op": "softenBoundary", "id": "paint", "from": "photo" }
]
```

MCP 组合：`compo_face_paint { projectDir, photoLayer, paintLayer, seed,
hairLocks?, detail?, detailRegions?, detailScale?, soften? }`
原子跑完整个批次（opId 重放语义）。

## 验证：格子对比（「看」的能力）

`npx tsx scripts/genesis-face-grid-compare.ts` 把头框拆成 10×12 网格，
逐格打印平均色 ΔE（照片 vs 渲染）和边缘能量，排出最差格，写出
`demo/genesis-face/grid-compare.png`（照片 | 渲染 | ΔE 热图，带格线，
标注最差格）。门槛：mean ΔE ≤ 15。这是**方法论**——只靠目视的点状修复
两次找错了位置（耳朵修正了两轮）；格子告诉我们**哪里**，像素告诉我们
**为什么**。

## 陷阱

- `faceFit` 需要照片图层有像素，且抠图模型已安装（`models/u2net.onnx`；
  无原生 CLI 时纯 TS 几何回退可用）
- `planStrokes` 经原生引擎物化——先构建一次
  （`cd engine-rs && cargo build --release`），否则重放会说明
- 笔画记录的颜色是引擎原生 0..1 浮点；op 接受 0..255 并自动归一
- 分辨率无关是构造出来的：`scaleFit` 把拟合搬到目标栅格（几何和两个
  网格的 cell 跟着走；比例、网格数量和轮廓**表**一起走），规划器所有
  长度都是 faceH 比例——按输出尺寸原生渲染/规划，不要画小了再放大
- **宽高比必须一致**：`scaleFit` 是等比缩放，不重新构图——`faceFit`
  拟合的照片图层应先裁成头框（与画布同宽高比），否则 op 会带着明确
  报错拒绝
- 轮廓测量从**脸部中心向外走**并桥接间隙（眉/眼/睫毛会把朴素
  最长 run 扫描切断，锚点塌成尖脸）；matte 单独会在白背景上漏判——
  每个头发像素还必须照片暗（亮度门控）
- 耳窗只在**实测侧**打开（`earBand.side`）；对称耳窗会在被头发遮挡的
  耳朵上画出浅色缺口
- 发缕组是平铺发丝之上的**强调层**——单独画会读成稀疏铁丝；发丝负责
  质感，发缕负责色带与分叉
- 飞丝必须**细且深**（照片的发丝是亮背景上的深色丝）——亮色粗弧在
  纸上读作灰色铁丝

## 能力墙（诚实的边界，2026-11-17）

- **软焦边界格**：参照图有镜头虚化（每条轮廓边约 8px 渐变）；画的边是
  清晰的。**轮廓已解决**（v16）：`softenBoundary` 沿实测边行走模糊
  记录——脸轮廓、发幕、**发际拱线**都走；边界格 ΔE 下降，分缝线读作
  柔和。残余：发量**内部**的镜头虚化纹理未建模——那是整幅柔化，不是
  边界行走。
- **对称轮廓模型**：**按测量所能已解决**（v17）：逐侧轮廓表
  （`outlineL`/`outlineR`，钳制在对称下颌模型 ±0.02——软颌发缘会让
  行走越入发幕；本照片的真实不对称（下颌 ≤1px、耳朵凸起）就在测量
  噪声底上，可见收益是耳侧边界）。
- **刘海/分缝拓扑**：**已解决**（v17）：逐列发际线表（`hairlineCols`
  ——每 3px 列的第一段持续皮肤行）替换了平滑拱反演；真实的中分与
  太阳穴扫弧得到渲染，柔化 pass 沿实测曲线行走。
- **发丝反光**：**已按数据解决**（v17）：`planGlints` 在场的亮带里沿
  发流方向放长条亮笔触（Kajiya-Kay 切向对齐原理适配到笔画数据）——
  垂落的受光条是笔画，和其他一切一样可重放。引擎级升级（逐点笔尖
  angle/roundness 动力学，photocraft 规格）对通用笔刷仍开放。
- **耳朵微观结构**：耳朵是实测窗内的椭圆 + 耳轮/耳甲/耳垂阴影；
  参数化耳网格（从照片测曲率）是下一步——无参考，自研。
- **毛孔毛囊级分布**：毛孔跟随残差网格（参照有纹理的地方）；毛囊级
  聚簇是程序化升级，自研。
