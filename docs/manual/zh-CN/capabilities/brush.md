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

## 常见坑

- 低流量叠加会越涂越浓，控制好笔数
- 在蒙版上彩色无效——只有明度

## 和 PS 的差别

同 PS 的画笔；差别：没有笔刷预设库和压感曲线，靠大小/硬度/不透明度三件套。

## 验证

```
compo probe <dir> --at 100,20
```
