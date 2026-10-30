---
id: transform-exact
kind: capability
status: done
family: filters
ui: 编辑 › 变换精确值…，输入位置/尺寸/旋转
verify: compo validate <dir>
ps: 同 PS 的变换数值栏；差别：没有「再次变换」(Ctrl+Shift+T) 的快捷键链。
---
# 精确变换

## 什么时候用

要对齐到具体数值时：UI 切图、多尺寸物料、需要可复现的位移。

## 三步上手

1. 选中图层
2. 编辑 › 变换精确值…
3. 输入 X/Y/宽/高/旋转，确认

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 宽高是图层包围盒，不是像素内容
- 旋转后包围盒会变，连续变换要重新读值

## 和 PS 的差别

同 PS 的变换数值栏；差别：没有「再次变换」(Ctrl+Shift+T) 的快捷键链。

## 验证

```
compo validate <dir>
```
