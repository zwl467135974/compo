---
id: headless-painting
kind: capability
status: done
family: draw-type
tool: compo_apply
ui: 编辑器画笔的同一批笔画；无头 agent 走下面的 op
verify: `compo probe <dir> <points.json>` 直接探上墨像素
ps: Photoshop 绘画；区别 —— 笔画是数据（v13），像素是它的确定性光栅化。
---
# 无头绘画（空白层、v2 笔刷、保 alpha 颗粒）

## 什么时候用

agent 在没有编辑器的画布上作画：渲染帧上的细节 pass、游戏资产的甲缝/
铆钉/磨损、抠出主体上的颗粒。按顺序三步：

## 三步

1. **空白绘画层** —— `addLayer` 不带图像源，op 自己物化透明光栅；
   调用方零文件系统操作：

   ```json
   { "op": "addLayer", "layer": { "id": "detail", "kind": "image" } }
   ```

2. **v2 笔刷笔画** —— 带有 `brush` spec 的 `strokePath` 转发给原生绘画
   引擎（笔通道、flow、散布、喷枪、对称、纹理/双重笔尖）。点带
   `pressure`；`record: true` 把笔画镜像进层的 `strokes`（格式 v13）：

   ```json
   { "op": "strokePath", "id": "detail", "record": true, "seed": 11,
     "brush": { "size": 6, "hardness": 0.8, "color": [30,34,44], "flow": 0.9, "pressure_size": true },
     "points": [{ "x": 30, "y": 60, "pressure": 1 }, { "x": 170, "y": 60, "pressure": 0.8 }] }
   ```

   需要一次性构建原生引擎：`cd engine-rs && cargo build --release`
   （或把 `COMPO_NATIVE_ENGINE` 指向现成的 compo-rs 二进制）。缺失时
   报错文案就是这句。

   **画布纹理** —— 同一个 op 在 `brush` 旁边接受 `grain`（记录用格式 30）：
   按每个像素在图层里的位置，把程序图案并进笔画。只有墨带纹理——墨底下
   的栅格不动，橡皮按同一个系数擦除，蒙版笔画（`target: "mask"`）把它显示
   成亮度：

   ```json
   { "op": "strokePath", "id": "detail", "record": true, "seed": 11,
     "grain": { "style": "canvas", "size": 64, "seed": 3, "depth": 1 },
     "brush": { "size": 6, "hardness": 1, "color": [30,34,44] },
     "points": [{ "x": 30, "y": 60 }, { "x": 170, "y": 60 }] }
   ```

   `style` 是 `noise`（默认）、`canvas`、`paper` 或 `dots`；`size` 是图案块
   的边长（像素，默认 128），`depth`（0..1，必填）是墨取用它的多少。
   `record: true` 把 `grain` 写在图层的笔画记录上、把文档带到 30，重放时
   这一笔画出来就是带纹理的。密度工具（`strokePath { tool }`）没有画布
   纹理，传了会被拒绝。

3. **保 alpha 的颗粒** —— `paintProcedural` 默认
   `alpha: "preserve"`：程序化像素只落在层已有的剪影之内。
   `"overwrite"` 覆盖整个矩形（P0 之前的行为）。

## 透明主体配方

给非矩形主体加质感，三行：

```json
{ "op": "addLayer", "layer": { "id": "plate", "kind": "image" }, "imageSource": "plate.png" },
{ "op": "paintProcedural", "id": "plate", "kind": "grain", "seed": 4 },
{ "op": "setMaskSource", "id": "plate", "source": "plate" }
```

当颗粒需要跟随与层自身 alpha 不同的形状时，用显式蒙版替代：保持默认
`alpha`（preserve），或用 `setMaskSource source` 采样另一层的 alpha。

## 陷阱

- `strokePath` v2 从格式 28 起接受 `target: "mask"`：画笔颜色的亮度落到蒙版上
  （`erase: true` 是黑），图层没有蒙版时先建一张全白的，图层的像素不动。
  `record: true`、`setStrokes` 与 `addStrokes` 支持把蒙版记录（`target: "mask"`）
  记在像素笔画旁边、按目标分别栅格化，并把文档带到 28
- v2 笔刷颜色是直 RGBA —— 三通道 `[r,g,b]` 自动补 alpha 1
- 旋转/各向异性缩放的层不可作为绘画目标（编辑器同规则）
