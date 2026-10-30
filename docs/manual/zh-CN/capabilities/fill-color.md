---
id: fill-color
kind: capability
status: done
family: draw-type
ui: 编辑 › 填充前景色 (Alt+Backspace) / 填充背景色 (Ctrl+Delete)
verify: compo probe <dir> --region 100,100,80,80
ps: 同 PS 的填充快捷键；差别：没有「内容识别」填充选项，那在 编辑 › 内容感知填充。
---
# 填充前景色/背景色

## 什么时候用

整层或选区快速上色。比画笔快，比形状层更直接。

## 三步上手

1. 设前景色或背景色
2. 需要限定范围就先建选区
3. 按 Alt+Backspace 或 Ctrl+Delete

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 没有选区时填满整个图层
- 在蒙版上填充等于全白或全黑，会整块显示/隐藏

## 和 PS 的差别

同 PS 的填充快捷键；差别：没有「内容识别」填充选项，那在 编辑 › 内容感知填充。

## 验证

```
compo probe <dir> --region 100,100,80,80
```
