---
id: blend-modes
kind: capability
status: done
family: layers-blend
ops: updateLayer
ui: 图层面板顶部的混合模式下拉（24 种）
verify: compo validate <dir>
ps: 24 种，覆盖 PS 的常用集；差别：没有 Dissolve / Darker Color / Lighter Color。
---
# 混合模式

## 什么时候用

要让两层发生光学关系而不是简单覆盖时：叠加纹理、压暗、提亮、着色。

## 三步上手

1. 选中上层
2. 选混合模式
3. 配合不透明度微调强度

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 混合模式作用于下方**所有**可见层，不只是下一层
- 剪贴层只和基底混合，行为不同

## 和 PS 的差别

24 种，覆盖 PS 的常用集；差别：没有 Dissolve / Darker Color / Lighter Color。

## 验证

```
compo validate <dir>
```
