---
id: brush
kind: capability
status: done
family: draw-type
op: strokePath
ui: 工具栏「画笔」(B)；选项栏调大小/硬度/不透明度/流量
verify: compo probe <dir> --at 100,20
scenario: stroke
expect: point[0].r>200;point[0].g>200;point[0].b>200
ps: 同 PS 的画笔；差别：没有笔刷预设库和压感曲线，靠大小/硬度/不透明度三件套。
---
# 画笔

## 什么时候用

补像素、画蒙版、手绘。蒙版绘画时它改的是明度，不是颜色。

## 三步上手

1. 选画笔，设大小和硬度
2. 在画布上拖
3. 硬度 0 做过渡，硬度 100 做硬边

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

画一笔有三条路，每一条都留下这一笔的记录（2026-11-30 起——`src/paint/hand-strokes.ts`）：

- 默认——共享的密度笔刷：`strokePath { tool: "brush" }` 跑的是它，也重放旧的 `bake: true` / `"ts"` 配方。肖像线（`fieldStrokes`、`portraitDetail`）现在由 v2 绘画引擎以 `bake: "native"` 烘焙——agent 侧和 图层 ›「手绘肖像…」里都一样。它自己的记录是 `density` 记录，经密度笔刷精确重放
- GPU 加速（设置 › 性能，默认关）——同一支笔刷在 GPU 上；软边与 CPU 的可能差 1/255，记录标 `approx`
- v2 绘画引擎（设置 › v2 笔刷，实验性）——Photoshop 式的动态：压感粗细、流量、散布、纹理和混色笔。它是笔画数据（`layer.strokes`、`setStrokes`）、op 通道 `bake: "native"`，以及肖像线笔画烘焙背后的引擎。记录是引擎自己的，经引擎重放

记录写明是哪条路画的；修正（图层 › 「提交修正…」）把它们都带上，文件 › 导出笔画记录（v2） 导出引擎的那一种。

## 常见坑

- 低流量叠加会越涂越浓，控制好笔数
- 在选区里画的笔画，要同一个选区才能精确重画
- 在蒙版上彩色无效——只有明度

## 和 PS 的差别

同 PS 的画笔；差别：没有笔刷预设库和压感曲线，靠大小/硬度/不透明度三件套。

## 验证

```
compo probe <dir> --at 100,20
```
