---
id: layer-properties
kind: capability
status: done
family: layers-blend
ops: updateLayer, setLayerAnimation
ui: 图层面板顶部的不透明度 / 填充两个滑杆；双击图层名重命名
verify: compo validate <dir>
ps: 同 PS 的不透明度/填充；差别：填充值存在 manifest 里，agent 可以直接改。
---
# 不透明度与填充不透明度

## 什么时候用

要让图层变淡但保留效果，或让像素变淡但效果不变时。

## 三步上手

1. 选中图层
2. 拖不透明度：整体（含效果）变淡
3. 拖填充：只淡像素，阴影/发光保持

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 填充为 0 的层仍会画出阴影/发光——这是特性不是 bug
- 两个滑杆都影响合成结果，导出前确认

## 和 PS 的差别

同 PS 的不透明度/填充；差别：填充值存在 manifest 里，agent 可以直接改。

## 验证

```
compo validate <dir>
```
