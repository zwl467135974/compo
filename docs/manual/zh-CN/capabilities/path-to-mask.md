---
id: path-to-mask
kind: capability
status: done
family: draw-type
ops: pathToMask, pathFromImage
ui: agent-only：`compo apply` 的 `pathToMask`（桌面端用钢笔闭合后走「选区 → 蒙版」）
verify: compo probe <dir> --at 64,96 --at 128,96
scenario: path-mask
expect: point[0].r>200;point[0].g<40;point[1].r<30
ps: PS 是「路径 → 建立选区 → 添加蒙版」三步；我们一个 op，桌面端仍走选区两步。
---
# 路径转蒙版

## 什么时候用

把矢量轮廓变成蒙版，边缘保持可再编辑的精度。批量处理时尤其有用。

## 三步上手

1. 准备一条闭合路径（`addPath`）
2. `pathToMask` 指定图层与路径
3. 用 `probe --subject` 检查覆盖

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 开放路径会被拒绝
- 路径坐标是文档空间，换画布尺寸要重算

## 和 PS 的差别

PS 是「路径 → 建立选区 → 添加蒙版」三步；我们一个 op，桌面端仍走选区两步。

## 验证

```
compo probe <dir> --at 64,96 --at 128,96
```
