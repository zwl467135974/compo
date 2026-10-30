---
id: layer-stack
kind: capability
status: done
family: layers-blend
ops: addLayer, removeLayer, reorderLayer
ui: 图层 › 新建图层 / 复制图层 / 删除图层；面板里拖拽重排
verify: compo validate <dir>
scenario: layer-ops
ps: 同 PS 的图层栈；差别：没有图层搜索和图层组嵌套深度限制提示。
---
# 图层栈：新建、复制、删除、重排

## 什么时候用

任何多图层工作的起点。层级顺序决定谁盖住谁。

## 三步上手

1. Ctrl+N 新建空层，Ctrl+J 复制
2. 在面板里拖拽调整顺序
3. 拖到组标题上会进组，注意缩进

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 删除只靠撤销找回，没有回收站
- 重排后剪贴蒙版的基底可能变，检查 clipTo

## 和 PS 的差别

同 PS 的图层栈；差别：没有图层搜索和图层组嵌套深度限制提示。

## 验证

```
compo validate <dir>
```
