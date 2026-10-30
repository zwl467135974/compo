---
id: pen-path
kind: capability
status: done
family: draw-type
ops: addPath, updatePath, deletePath
ui: 工具栏「钢笔」(P)：点击落点，回到起点/Enter/双击闭合，Esc 取消
verify: compo validate <dir>
ps: 同 PS 的钢笔；差别：没有「转换点工具」，锚点类型在路径选择里改。
---
# 钢笔与路径

## 什么时候用

要精确轮廓：产品剪影、Logo、路径转蒙版。比套索准，比魔棒可控。

## 三步上手

1. 沿轮廓逐点点击
2. 闭合路径（回到起点或 Enter）
3. 用路径选择工具调锚点，再转蒙版

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 没闭合的路径不能转蒙版
- 锚点太多会让边缘发硬，弧线用少点+手柄

## 和 PS 的差别

同 PS 的钢笔；差别：没有「转换点工具」，锚点类型在路径选择里改。

## 验证

```
compo validate <dir>
```
