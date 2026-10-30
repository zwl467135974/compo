---
id: icon-shape
kind: task
status: done
family: draw-type
op: addLayer
ui: 形状工具 (U) → 圆角矩形/椭圆 → 选项栏调圆角与颜色
verify: compo validate <dir>
ps: 同 PS 的形状工具；差别：没有布尔运算面板，合并要绕路径。
---
# 画一个图标形状

## 什么时候用

UI 图标的基础几何：底板、圆环、指示点。形状层可再编辑。

## 步骤

1. 拖出底板圆角矩形
2. 再拖一个圆做内圈
3. 用对齐把两者居中
4. 需要合并时走钢笔的路径操作

## 常见失败

- 圆角超过短边一半会被夹到一半
- 多个形状层叠放顺序错了会遮住

## 和 PS 的差别

同 PS 的形状工具；差别：没有布尔运算面板，合并要绕路径。

## 验证

```
compo validate <dir>
```
