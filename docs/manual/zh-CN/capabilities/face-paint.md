---
id: face-paint
kind: capability
status: done
family: draw-type
tool: compo_face_paint
ui: 编辑器的「面部绘画…」面板（工具菜单 / 命令面板）
verify: `compo probe` 探拟合区 + 计划/记录数
ps: 参照照片画人像；区别——读取是密集的（抠图+场+调色板+光拟合），画完全由
    我们自己的管线生成（零照片像素），且每一笔都是可重放的笔画数据。
---
# 面部绘画：读取照片，画出脸来

## 什么时候用

把参考照片变成一张画出来的脸：照片的色调与光落点被测量并拟合成参数；
画本身由我们自己的管线生成（几何 → 明暗 → 五官 → 规划笔画）。闭环：
读取 → 拟合 → 渲染 → 规划 → 验证。

## 四个 op（经 compo_face_paint 一个原子批次）

1. **`faceFit { id }`** — 照片图层的密集读取：抠图（u2net）、掩码低通场、
   调色板（肤/发亮度百分位）、光落点网格（对自家渲染器两阶段阻尼拟合）、
   几何（有原生 CLI 时 YuNet 行，纯 TS 回退）→ 存为层的 `faceFit`
   （格式 v14）。
2. **`faceRender { id, into }`** — 把拟合脸渲染进 `into` 的光栅。解析管线
   × 拟合参数——零照片像素。
3. **`planStrokes { id, into, seed }`** — 笔画规划器把细节笔画追加进
   `into` 的 `strokes`（笔画即数据）：发丝（场采样色、轮廓钳位；
   `hairLocks` 在其上叠加**发缕组**——每缕一色、每缕 3-5 根、部分中途
   分叉）、飞丝、眉、睫毛簇、虹膜、唇部高光。同种子 = 同计划。
4. **`faceDetail { id, into, regions?, scale? }`** — 局部高精度重绘：以
   `scale`× 重渲染整帧，把指定区域（`eyeL eyeR earL earR mouth nose`）
   盒平均回写底图——五官关键处获得子像素平滑，区域外一字不动。

```json
[
  { "op": "faceFit", "id": "photo" },
  { "op": "faceRender", "id": "photo", "into": "paint" },
  { "op": "faceDetail", "id": "photo", "into": "paint", "regions": ["earL", "earR", "mouth"], "scale": 3 },
  { "op": "addLayer", "layer": { "id": "strokes", "kind": "image" } },
  { "op": "planStrokes", "id": "photo", "into": "strokes", "seed": 20261117, "hairLocks": 12 }
]
```

MCP 组合：`compo_face_paint { projectDir, photoLayer, paintLayer, seed,
hairLocks?, detail?, detailRegions?, detailScale? }`
原子跑完整个批次（opId 重放语义）。

## 陷阱

- `faceFit` 需要照片图层有像素，且抠图模型已安装（`models/u2net.onnx`；
  无原生 CLI 时纯 TS 几何回退可用）
- `planStrokes` 经原生引擎物化——先构建一次
  （`cd engine-rs && cargo build --release`），否则重放会说明
- 笔画记录的颜色是引擎原生 0..1 浮点；op 接受 0..255 并自动归一
- 分辨率无关是构造出来的：`scaleFit` 把拟合搬到目标栅格（几何和两个
  网格的 cell 跟着走；比例和网格数量不变），规划器所有长度都是 faceH
  比例——按输出尺寸原生渲染/规划，不要画小了再放大
- **宽高比必须一致**：`scaleFit` 是等比缩放，不重新构图——`faceFit`
  拟合的照片图层应先裁成头框（与画布同宽高比），否则 op 会带着明确
  报错拒绝
- 发丝在耳窗处终止（那里的头发掖在耳后）；把发丝钳到窗沿会画出一条
  切开耳朵的直线段
- 发缕组是平铺发丝之上的**强调层**——单独画会读成稀疏铁丝；发丝负责
  质感，发缕负责色带与分叉
